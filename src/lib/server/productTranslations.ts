// "Uzupełnij brakujące tłumaczenia": only the empty languages of a product are filled,
// first from the local PL/FR/EN/DE dictionary, then (when the administrator chose an AI
// engine on purpose: the managed llama-server or an OpenAI-compatible server) with one
// short request that asks only for the missing language keys. Names the user typed are
// never overwritten, a raw name is never copied as a translation, and a failing engine
// never undoes or blocks what the dictionary gave. Every query is limited to the userId.
import { generateId } from '#lib/auth';
import { shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { DICTIONARY_VERSION, PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
import { receiptSearchName } from '#lib/productNames/receiptName';
import { automaticProductNames } from '#lib/productNames/translate';
import { normalizeProductText } from '#lib/productText';
import { catalogEntries, findNameConflict, isProductNameLocale, namesByProduct, refreshAutoCategory, toNameDtos, type ProductNameRow } from '#lib/server/shoppingProductNames';
import { shoppingError } from '#lib/shoppingErrors';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;

export type TranslationSource = { locale: ProductNameLocale; name: string };
/** Asks an engine for the missing names; null when no engine may be asked or it failed. */
export type Translator = (source: TranslationSource, missing: ProductNameLocale[]) => Promise<Partial<Record<ProductNameLocale, string>> | null>;
export type FillResult = { filled: number; aiFilled: number; missing: ProductNameLocale[] };

/** The interface language first, then the others in the usual order. */
const localeOrder = (ui: ProductNameLocale) => [ui, ...PRODUCT_NAME_LOCALES.filter(locale => locale !== ui)];

/** The languages without a name (the base language is the product's own name). */
export function missingLocales(product: Pick<Product, 'nameLocale'>, rows: ProductNameRow[]): ProductNameLocale[] {
	return PRODUCT_NAME_LOCALES.filter(locale => locale !== product.nameLocale && !rows.some(row => row.locale === locale && row.source !== 'receipt'));
}

/**
 * The text translated from: the interface language when it has a name; otherwise the
 * first name the user typed (the base name counts), then an automatic one, then a name
 * printed on a receipt (in the receipt's language), each from the interface language on.
 */
export function translationSource(product: Pick<Product, 'name' | 'nameLocale'>, rows: ProductNameRow[], ui: ProductNameLocale): TranslationSource | null {
	const order = localeOrder(ui);
	const own = (locale: ProductNameLocale, kinds: string[]) => {
		if (locale === product.nameLocale && kinds.includes('manual')) return product.name;
		return rows.find(row => row.locale === locale && kinds.includes(row.source))?.name ?? null;
	};
	const shown = own(ui, ['manual', 'auto']);
	if (shown) return { locale: ui, name: shown };
	for (const kinds of [['manual'], ['auto'], ['receipt']]) {
		for (const locale of order) {
			const name = own(locale, kinds);
			if (name) return { locale, name: kinds[0] === 'receipt' ? receiptSearchName(name) || name : name };
		}
	}
	return null;
}

function writeName(tx: Tx, userId: string, product: Product, locale: ProductNameLocale, name: string, now: number) {
	tx.insert(shoppingProductNames).values({
		id: generateId(16), userId, productId: product.id, locale, name: name.slice(0, 160), normalizedName: normalizeShoppingProductName(name),
		source: 'auto', dictionaryVersion: DICTIONARY_VERSION, createdAt: now, updatedAt: now
	}).onConflictDoNothing().run();
}

/** A usable name for a missing language: not empty, not the source copied, no clash with another product. */
function acceptable(name: unknown, source: TranslationSource, others: ReturnType<typeof catalogEntries>, product: Product): name is string {
	if (typeof name !== 'string') return false;
	const text = name.trim();
	if (!text || text.length > 80 || !/\p{L}/u.test(text)) return false;
	if (normalizeProductText(text) === normalizeProductText(source.name) || normalizeProductText(text) === normalizeProductText(product.name)) return false;
	return !findNameConflict(others, text, product);
}

/** Dictionary step, in one transaction: returns the source and the languages still missing. */
export function fillFromDictionary(tx: Tx, userId: string, productId: string, ui: ProductNameLocale, now = Date.now()): { product: Product; source: TranslationSource | null; filled: number; missing: ProductNameLocale[] } | null {
	const product = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get() as Product | undefined;
	if (!product) return null;
	const rows = namesByProduct(tx, [userId], [productId], { receiptNames: true }).get(productId) ?? [];
	const missing = missingLocales(product, rows);
	const source = translationSource(product, rows, ui);
	if (!missing.length || !source) return { product, source, filled: 0, missing };
	const others = catalogEntries(tx, userId, productId);
	const translated = automaticProductNames(receiptSearchName(source.name) || source.name, source.locale);
	let filled = 0;
	for (const locale of missing) {
		const name = translated[locale];
		if (!acceptable(name, source, others, product)) continue;
		writeName(tx, userId, product, locale, name.trim(), now);
		filled++;
	}
	if (filled) refreshAutoCategory(tx, userId, productId);
	const after = namesByProduct(tx, [userId], [productId], { receiptNames: true }).get(productId) ?? [];
	return { product, source, filled, missing: missingLocales(product, after) };
}

/** Writes the engine's answer for the languages that are still empty. */
export function storeEngineNames(tx: Tx, userId: string, productId: string, source: TranslationSource, names: Partial<Record<ProductNameLocale, string>>, now = Date.now()): number {
	const product = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get() as Product | undefined;
	if (!product) return 0;
	const rows = namesByProduct(tx, [userId], [productId], { receiptNames: true }).get(productId) ?? [];
	const others = catalogEntries(tx, userId, productId);
	let written = 0;
	for (const locale of missingLocales(product, rows)) {
		const name = names[locale];
		if (!acceptable(name, source, others, product)) continue;
		writeName(tx, userId, product, locale, name.trim(), now);
		written++;
	}
	if (written) refreshAutoCategory(tx, userId, productId);
	return written;
}

/** The whole fill for one product: the dictionary, then the engine for what is left. */
export async function fillProductTranslations(db: Tx, userId: string, productId: string, ui: ProductNameLocale, translator: Translator | null): Promise<FillResult | null> {
	const first = db.transaction((tx: Tx) => fillFromDictionary(tx, userId, productId, ui));
	if (!first) return null;
	let aiFilled = 0;
	if (first.missing.length && first.source && translator) {
		let answer: Partial<Record<ProductNameLocale, string>> | null = null;
		try { answer = await translator(first.source, first.missing); } catch { answer = null; }
		if (answer) aiFilled = db.transaction((tx: Tx) => storeEngineNames(tx, userId, productId, first.source!, answer!));
	}
	const rows = namesByProduct(db, [userId], [productId], { receiptNames: true }).get(productId) ?? [];
	return { filled: first.filled, aiFilled, missing: missingLocales(first.product, rows) };
}

/** Products of the user with at least one empty language. */
export function productsWithMissingNames(tx: Tx, userId: string): string[] {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const names = namesByProduct(tx, [userId]);
	return products.filter(product => missingLocales(product, names.get(product.id) ?? []).length > 0).map(product => product.id);
}

/** At most this many products are sent to the AI engine in one bulk fill. */
export const BULK_AI_PRODUCTS = 20;

/**
 * POST { action: 'fill', locale, productId? } of /api/shopping-hub/names: one product, or
 * the whole catalog without productId. The interface language (locale) is the preferred
 * source text; the engine is asked for at most BULK_AI_PRODUCTS products at once.
 */
export async function fillTranslations(db: Tx, userId: string, body: Record<string, unknown>, translator: Translator | null): Promise<Response> {
	if (body.action !== 'fill' || !isProductNameLocale(body.locale)) return shoppingError('invalid_request', 400);
	const ui = body.locale;
	if (body.productId !== undefined) {
		const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
		if (!productId) return shoppingError('invalid_request', 400);
		const result = await fillProductTranslations(db, userId, productId, ui, translator);
		if (!result) return shoppingError('product_not_found', 404);
		return Response.json({ ok: true, ...result, names: toNameDtos(namesByProduct(db, [userId], [productId]).get(productId)) });
	}
	let filled = 0, aiFilled = 0, aiAsked = 0, products = 0;
	for (const productId of productsWithMissingNames(db, userId)) {
		const useAi = translator && aiAsked < BULK_AI_PRODUCTS ? translator : null;
		const result = await fillProductTranslations(db, userId, productId, ui, useAi ? async (source, missing) => { aiAsked++; return useAi(source, missing); } : null);
		if (!result) continue;
		filled += result.filled; aiFilled += result.aiFilled;
		if (result.filled || result.aiFilled) products++;
	}
	return Response.json({ ok: true, filled, aiFilled, products, remaining: productsWithMissingNames(db, userId).length });
}

