// Alternative product names (PL, FR, EN, DE). One catalog product keeps its EAN
// codes and price history; only its names differ per language. Every query is
// limited to the given userId.
import { generateId } from '#lib/auth';
import { shoppingProductNames, shoppingProducts, users } from '#lib/db/schema';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { DICTIONARY_VERSION, PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
import { automaticProductNames, detectProductNameLocale } from '#lib/productNames/translate';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';
import { detectProductCategory } from '#lib/productCategory';

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;
export type ProductNameRow = typeof shoppingProductNames.$inferSelect;
export type ProductNameDto = { locale: ProductNameLocale; name: string; source: 'auto' | 'manual' };

export function isProductNameLocale(value: unknown): value is ProductNameLocale {
	return typeof value === 'string' && (PRODUCT_NAME_LOCALES as readonly string[]).includes(value);
}

/** The user's app language when it is one of the product-name languages, otherwise English. */
export function userProductLocale(tx: Tx, userId: string): ProductNameLocale {
	const row = tx.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).get();
	try {
		const lang = row?.settings ? JSON.parse(row.settings)?.lang : undefined;
		return isProductNameLocale(lang) ? lang : 'en';
	} catch {
		return 'en';
	}
}

/**
 * Names of products per language. Names read from receipts ('receipt') are left out
 * unless asked for: they only help matching and are never a product's shown name.
 */
const NOT_RECEIPT = sql`source <> 'receipt'`;

export function namesByProduct(tx: Tx, userIds: string[], productIds?: string[], options: { receiptNames?: boolean } = {}): Map<string, ProductNameRow[]> {
	const result = new Map<string, ProductNameRow[]>();
	if (!userIds.length || (productIds && !productIds.length)) return result;
	const owners = productIds
		? and(inArray(shoppingProductNames.userId, userIds), inArray(shoppingProductNames.productId, productIds))
		: inArray(shoppingProductNames.userId, userIds);
	const rows: ProductNameRow[] = tx.select().from(shoppingProductNames)
		.where(options.receiptNames ? owners : and(owners, ne(shoppingProductNames.source, 'receipt'))).all();
	for (const row of rows) result.set(row.productId, [...(result.get(row.productId) ?? []), row]);
	return result;
}

export function toNameDtos(rows: ProductNameRow[] | undefined): ProductNameDto[] {
	return (rows ?? []).filter(row => row.source !== 'receipt').map(row => ({ locale: row.locale, name: row.name, source: row.source as 'auto' | 'manual' }))
		.sort((a, b) => PRODUCT_NAME_LOCALES.indexOf(a.locale) - PRODUCT_NAME_LOCALES.indexOf(b.locale));
}

/** One matcher entry per name (base and alternative), all pointing at the same product. */
export type CatalogEntry = { id: string; name: string; brand: string | null; unit: string | null; barcode: null; product: Product };

export function catalogEntries(tx: Tx, userId: string, exceptProductId?: string): CatalogEntry[] {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all()
		.filter((product: Product) => product.id !== exceptProductId);
	const names = namesByProduct(tx, [userId], undefined, { receiptNames: true });
	return products.flatMap(product => entriesFor(product, names.get(product.id)));
}

export function entriesFor(product: Product, rows: { name: string }[] | undefined): CatalogEntry[] {
	const base = { id: product.id, brand: product.brand, unit: product.unit, barcode: null, product } as const;
	return [{ ...base, name: product.name }, ...(rows ?? []).map(row => ({ ...base, name: row.name }))];
}

/**
 * Same conflict rule as for adding or editing a product (brand, package size and
 * unit are compared too), applied to base and alternative names of the user's
 * other products.
 */
export function findNameConflict(entries: CatalogEntry[], name: string, product: { id: string; brand: string | null; unit: string | null }): Product | undefined {
	return findMatchingShoppingProduct(entries.filter(entry => entry.id !== product.id), { name, brand: product.brand, unit: product.unit, barcode: null })?.product;
}

/**
 * Brings the automatic names of one product in line with its base name:
 * - manual names are never touched;
 * - an automatic name is rewritten in place (no duplicate rows) or removed when the
 *   dictionary does not know the new base name;
 * - the row for the base language is removed (the base name covers it);
 * - a translation that would clash with another product of the user is skipped.
 * Writes only what changed; returns the number of written rows.
 */
export function syncAutomaticNames(tx: Tx, userId: string, product: Product, options: { rows?: ProductNameRow[]; entries?: CatalogEntry[]; now?: number } = {}): number {
	const locale = product.nameLocale;
	if (!locale) {
		refreshAutoCategory(tx, userId, product.id);
		return 0;
	}
	const rows: ProductNameRow[] = options.rows ?? namesByProduct(tx, [userId], [product.id]).get(product.id) ?? [];
	const entries = options.entries ?? catalogEntries(tx, userId, product.id);
	const wanted = automaticProductNames(product.name, locale);
	const now = options.now ?? Date.now();
	let writes = 0;
	for (const target of PRODUCT_NAME_LOCALES) {
		const row = rows.find(item => item.locale === target);
		if (target === locale) {
			if (row) {
				tx.delete(shoppingProductNames).where(and(eq(shoppingProductNames.id, row.id), eq(shoppingProductNames.userId, userId))).run();
				writes++;
			}
			continue;
		}
		if (row?.source === 'manual') continue;
		let name = wanted[target] ?? null;
		if (name && findNameConflict(entries, name, product)) name = null;
		if (!name) {
			if (row) {
				tx.delete(shoppingProductNames).where(and(eq(shoppingProductNames.id, row.id), eq(shoppingProductNames.userId, userId))).run();
				writes++;
			}
			continue;
		}
		if (row && row.name === name && row.dictionaryVersion === DICTIONARY_VERSION) continue;
		tx.insert(shoppingProductNames).values({
			id: row?.id ?? generateId(16), userId, productId: product.id, locale: target, name,
			normalizedName: normalizeShoppingProductName(name), source: 'auto',
			dictionaryVersion: DICTIONARY_VERSION, createdAt: row?.createdAt ?? now, updatedAt: now
		}).onConflictDoUpdate({
			target: [shoppingProductNames.productId, shoppingProductNames.locale],
			targetWhere: NOT_RECEIPT,
			set: { name, normalizedName: normalizeShoppingProductName(name), source: 'auto', dictionaryVersion: DICTIONARY_VERSION, updatedAt: now }
		}).run();
		writes++;
	}
	refreshAutoCategory(tx, userId, product.id);
	return writes;
}

/**
 * Detects the category of a product from its names with the local rules, unless the
 * user chose one ('manual'), which is never changed. Returns true when it changed.
 */
export function refreshAutoCategory(tx: Tx, userId: string, productId: string): boolean {
	const product = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get() as Product | undefined;
	if (!product || product.categorySource === 'manual') return false;
	const rows = namesByProduct(tx, [userId], [productId], { receiptNames: true }).get(productId) ?? [];
	const ordered = [...rows.filter(row => row.source !== 'receipt'), ...rows.filter(row => row.source === 'receipt')];
	const detected = detectProductCategory([{ name: product.name, locale: product.nameLocale }, ...ordered.map(row => ({ name: row.name, locale: row.locale }))]);
	// A department heading of a receipt stays until the rules know the product.
	if (!detected && product.categorySource === 'receipt') return false;
	const category = detected;
	const source = category ? 'auto' : null;
	if (product.category === category && product.categorySource === source) return false;
	tx.update(shoppingProducts).set({ category, categorySource: source })
		.where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).run();
	return true;
}

/**
 * The department heading of a receipt line for its product: the user's choice on the
 * preview is kept as theirs; a product without a category takes it (source
 * 'receipt'); a product with another category keeps it, and the difference is
 * returned to be asked about, unless the product was just created (its own rules
 * won) or the heading is a broad one (">> EPICERIE").
 */
export function applyReceiptSection(tx: Tx, userId: string, productId: string, line: { section?: string | null; sectionBroad?: boolean; useSection?: boolean }, created: boolean): { current: string; proposed: string } | null {
	if (!line.section) return null;
	const product = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get() as Product | undefined;
	if (!product) return null;
	if (line.useSection) {
		if (product.category !== line.section || product.categorySource !== 'manual') setProductCategory(tx, userId, productId, line.section);
		return null;
	}
	if (!product.category) {
		tx.update(shoppingProducts).set({ category: line.section, categorySource: 'receipt' })
			.where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).run();
		return null;
	}
	if (product.category === line.section || created || line.sectionBroad) return null;
	return { current: product.category, proposed: line.section };
}

/** The user's category for a product (null gives it back to the rules). */
export function setProductCategory(tx: Tx, userId: string, productId: string, category: string | null): void {
	tx.update(shoppingProducts).set({ category, categorySource: category ? 'manual' : null })
		.where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).run();
	if (!category) refreshAutoCategory(tx, userId, productId);
}

/** Stores a name typed by the user; it survives base-name edits. */
export function setManualName(tx: Tx, userId: string, productId: string, locale: ProductNameLocale, name: string, now = Date.now()) {
	tx.insert(shoppingProductNames).values({
		id: generateId(16), userId, productId, locale, name, normalizedName: normalizeShoppingProductName(name),
		source: 'manual', dictionaryVersion: DICTIONARY_VERSION, createdAt: now, updatedAt: now
	}).onConflictDoUpdate({
		target: [shoppingProductNames.productId, shoppingProductNames.locale],
		targetWhere: NOT_RECEIPT,
		set: { name, normalizedName: normalizeShoppingProductName(name), source: 'manual', updatedAt: now }
	}).run();
	refreshAutoCategory(tx, userId, productId);
}

/**
 * Remembers a name printed on a receipt ("TOMATE GRAPPE") for the product it was
 * linked to, in the receipt's language, so the next scan matches it at once. Not
 * written when the product already carries that name.
 */
export function addReceiptName(tx: Tx, userId: string, product: Product, locale: ProductNameLocale, name: string, now = Date.now()): boolean {
	const normalizedName = normalizeShoppingProductName(name);
	if (!normalizedName || normalizedName === normalizeShoppingProductName(product.name)) return false;
	const known = namesByProduct(tx, [userId], [product.id], { receiptNames: true }).get(product.id) ?? [];
	if (known.some(row => row.normalizedName === normalizedName)) return false;
	tx.insert(shoppingProductNames).values({
		id: generateId(16), userId, productId: product.id, locale, name: name.trim().slice(0, 160), normalizedName,
		source: 'receipt', dictionaryVersion: DICTIONARY_VERSION, createdAt: now, updatedAt: now
	}).onConflictDoNothing().run();
	return true;
}

/**
 * Names given by an AI engine for a product created from a receipt ("Pomidor",
 * "Tomate"...), stored as automatic names in the languages still free.
 */
export function addEngineNames(tx: Tx, userId: string, product: Product, names: Partial<Record<ProductNameLocale, string>>, now = Date.now()): number {
	const rows = namesByProduct(tx, [userId], [product.id]).get(product.id) ?? [];
	let writes = 0;
	for (const locale of PRODUCT_NAME_LOCALES) {
		const name = names[locale]?.trim();
		if (!name || locale === product.nameLocale || rows.some(row => row.locale === locale)) continue;
		if (normalizeShoppingProductName(name) === normalizeShoppingProductName(product.name)) continue;
		tx.insert(shoppingProductNames).values({
			id: generateId(16), userId, productId: product.id, locale, name: name.slice(0, 160), normalizedName: normalizeShoppingProductName(name),
			source: 'auto', dictionaryVersion: DICTIONARY_VERSION, createdAt: now, updatedAt: now
		}).onConflictDoNothing().run();
		writes++;
	}
	refreshAutoCategory(tx, userId, product.id);
	return writes;
}

/**
 * Lazy fill for GET /api/shopping-hub: only products without a base language,
 * without any alternative name, or with automatic names from an older dictionary
 * are looked at, and only changed rows are written. Returns true when anything was written.
 */
export function ensureAutomaticNames(tx: Tx, userId: string): boolean {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const names = namesByProduct(tx, [userId]);
	const pending = products.filter(product => {
		const rows = names.get(product.id);
		return !product.nameLocale || !rows?.length || rows.some(row => row.source === 'auto' && row.dictionaryVersion < DICTIONARY_VERSION);
	});
	if (!pending.length) return false;
	let writes = 0;
	let fallback: ProductNameLocale | null = null;
	const entries = products.flatMap(product => entriesFor(product, names.get(product.id)));
	for (const product of pending) {
		let current = product;
		if (!product.nameLocale) {
			fallback ??= userProductLocale(tx, userId);
			const nameLocale = detectProductNameLocale(product.name, fallback);
			// The language is metadata: updatedAt of the product stays as it was.
			tx.update(shoppingProducts).set({ nameLocale }).where(and(eq(shoppingProducts.id, product.id), eq(shoppingProducts.userId, userId))).run();
			current = { ...product, nameLocale };
			writes++;
		}
		writes += syncAutomaticNames(tx, userId, current, { rows: names.get(product.id) ?? [], entries: entries.filter(entry => entry.id !== product.id) });
	}
	return writes > 0;
}

/**
 * Merging products: names typed by the user on the target win; manual names of the
 * source fill free languages, and the source's base name becomes a manual name in
 * its language when that language is free. Automatic names are rebuilt afterwards.
 */
export function mergeProductNames(tx: Tx, userId: string, source: Product, target: Product, now = Date.now()) {
	const rows = namesByProduct(tx, [userId], [source.id, target.id]);
	const targetManual = new Set((rows.get(target.id) ?? []).filter(row => row.source === 'manual').map(row => row.locale));
	const carried = (rows.get(source.id) ?? []).filter(row => row.source === 'manual').map(row => ({ locale: row.locale, name: row.name }));
	const printed = (namesByProduct(tx, [userId], [source.id], { receiptNames: true }).get(source.id) ?? []).filter(row => row.source === 'receipt');
	if (source.nameLocale) carried.push({ locale: source.nameLocale, name: source.name });
	tx.delete(shoppingProductNames).where(and(eq(shoppingProductNames.productId, source.id), eq(shoppingProductNames.userId, userId))).run();
	for (const item of carried) {
		if (item.locale === target.nameLocale || targetManual.has(item.locale)) continue;
		setManualName(tx, userId, target.id, item.locale, item.name, now);
		targetManual.add(item.locale);
	}
	for (const row of printed) addReceiptName(tx, userId, target, row.locale, row.name, now);
	syncAutomaticNames(tx, userId, target, { now });
}

export { localizedProductName } from '#lib/productNames/display';
