// Shared validation and line storage for POST/PUT /api/shopping-hub/receipts.
import { generateId } from '#lib/auth';
import { shoppingPriceObservations, shoppingProductBarcodes, shoppingProductNames, shoppingProducts, shoppingReceiptItemSnapshots, shoppingStoreItemCodes } from '#lib/db/schema';
import { isStoreItemCode, storeItemStoreKey } from '#lib/receipts/storeItemCode';
import { and, eq } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { addEngineNames, addReceiptName, catalogEntries, entriesFor, isProductNameLocale, syncAutomaticNames, userProductLocale, type CatalogEntry } from '#lib/server/shoppingProductNames';
import { detectProductNameLocale, genericProductNames } from '#lib/productNames/translate';
import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
import { receiptSearchName } from '#lib/productNames/receiptName';
import { catalogNameKey } from '#lib/shoppingVoiceParser';
import { parseShoppingCurrency, roundMoney, type ShoppingCurrency } from '#lib/shoppingMoney';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';
import { ShoppingApiError, type ShoppingErrorCode } from '#lib/shoppingErrors';

export const RECEIPT_MAX_LINES = 100;
export const RECEIPT_MAX_LINE_PRICE = 100000;
export const RECEIPT_MAX_QUANTITY = 10000;
/** Earliest accepted purchase date (2000-01-01 UTC). */
export const RECEIPT_MIN_PURCHASED_AT = Date.UTC(2000, 0, 1);
/** A purchase may be at most one day in the future (time zones, clock drift). */
export const RECEIPT_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;
export const BARCODE_PATTERN = /^\d{8,14}$/;
/** Client idempotency key: a UUID or another opaque token of safe characters. */
export const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;
export const RECEIPT_SOURCES = ['manual', 'ocr', 'qr', 'pdf', 'email', 'text', 'import'] as const;
export const RECEIPT_NUMBER_MAX = 64;
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number];

export type ReceiptLine = {
	name: string;
	brand: string | null;
	barcode: string | null;
	unit: string | null;
	/** Amount paid for the whole line after its discount, >= 0, rounded to cents. */
	price: number;
	/** Discount already subtracted from `price` (0 when none). */
	discount: number;
	quantity: number;
	/** Catalog product chosen by the client (checked against the user's catalog on save). */
	productId: string | null;
	/** Short generic names an AI engine gave for the line ("Pomidor", "Tomate"...), when it gave them. */
	names?: Partial<Record<ProductNameLocale, string>>;
	/** The shop's own article code of the line ("MO88203"), never an EAN. */
	storeItemCode?: string | null;
};

export type ReceiptInput = {
	storeName: string | null;
	purchasedAt: number;
	/** null when the client did not send a currency. */
	currency: ShoppingCurrency | null;
	lines: ReceiptLine[];
	/** Idempotency key of a new receipt (POST only); null when not sent. */
	clientRequestId: string | null;
	source: ReceiptSource;
	/** Number printed on the receipt; undefined when the field was not sent (PUT keeps the stored one). */
	receiptNumber?: string | null;
	/** Language the receipt is printed in, for the names read from it; null when not sent. */
	language?: ProductNameLocale | null;
};

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; code: ShoppingErrorCode; details?: Record<string, unknown> };

const fail = (code: ShoppingErrorCode, details?: Record<string, unknown>): { ok: false; code: ShoppingErrorCode; details?: Record<string, unknown> } => ({ ok: false, code, details });

function optionalText(value: unknown, max: number): { ok: true; value: string | null } | { ok: false } {
	if (value === undefined || value === null) return { ok: true, value: null };
	if (typeof value !== 'string' || value.trim().length > max) return { ok: false };
	return { ok: true, value: value.trim() || null };
}

export function validatePurchasedAt(value: unknown, now = Date.now()): number | null {
	const purchasedAt = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
	if (!Number.isFinite(purchasedAt) || purchasedAt < RECEIPT_MIN_PURCHASED_AT || purchasedAt > now + RECEIPT_FUTURE_TOLERANCE_MS) return null;
	return Math.round(purchasedAt);
}

export function validateReceiptBody(body: unknown, now = Date.now()): ValidationResult<ReceiptInput> {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_receipt');
	const input = body as Record<string, unknown>;
	const storeName = typeof input.storeName === 'string' ? input.storeName.trim().slice(0, 100) || null : null;
	const purchasedAt = validatePurchasedAt(input.purchasedAt, now);
	if (purchasedAt === null) return fail('invalid_date');
	let currency: ShoppingCurrency | null = null;
	if (input.currency != null) {
		currency = parseShoppingCurrency(input.currency);
		if (!currency) return fail('invalid_currency');
	}
	let clientRequestId: string | null = null;
	if (input.clientRequestId !== undefined && input.clientRequestId !== null) {
		if (typeof input.clientRequestId !== 'string' || !CLIENT_REQUEST_ID_PATTERN.test(input.clientRequestId)) return fail('invalid_receipt', { field: 'clientRequestId' });
		clientRequestId = input.clientRequestId;
	}
	const source = input.source === undefined || input.source === null ? 'manual' : input.source;
	if (!RECEIPT_SOURCES.includes(source as ReceiptSource)) return fail('invalid_receipt', { field: 'source' });
	let receiptNumber: string | null | undefined;
	if (input.receiptNumber !== undefined) {
		if (input.receiptNumber !== null && (typeof input.receiptNumber !== 'string' || input.receiptNumber.trim().length > RECEIPT_NUMBER_MAX)) return fail('invalid_receipt', { field: 'receiptNumber' });
		receiptNumber = typeof input.receiptNumber === 'string' ? input.receiptNumber.trim() || null : null;
	}
	if (input.language !== undefined && input.language !== null && !isProductNameLocale(input.language)) return fail('invalid_receipt', { field: 'language' });
	const language = isProductNameLocale(input.language) ? input.language : null;
	const items = input.items;
	if (!Array.isArray(items) || items.length < 1 || items.length > RECEIPT_MAX_LINES) return fail('invalid_receipt');
	const lines: ReceiptLine[] = [];
	for (const [index, raw] of items.entries()) {
		const line = raw as Record<string, unknown> | null;
		const invalid = () => fail('invalid_receipt_line', { line: index });
		if (!line || typeof line !== 'object' || Array.isArray(line)) return invalid();
		const name = typeof line.name === 'string' ? line.name.trim() : '';
		if (!name || name.length > 160) return invalid();
		// Receipt lines may be free (price 0, e.g. a promotion); manual product prices must be > 0.
		if (typeof line.price !== 'number' || !Number.isFinite(line.price) || line.price < 0 || line.price > RECEIPT_MAX_LINE_PRICE) return invalid();
		const quantity = line.quantity === undefined || line.quantity === null ? 1 : line.quantity;
		if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || quantity > RECEIPT_MAX_QUANTITY) return invalid();
		const brand = optionalText(line.brand, 120);
		const unit = optionalText(line.unit, 80);
		if (!brand.ok || !unit.ok) return invalid();
		let barcode: string | null = null;
		if (line.barcode !== undefined && line.barcode !== null) {
			if (typeof line.barcode !== 'string') return fail('invalid_barcode', { line: index });
			const trimmed = line.barcode.trim();
			if (trimmed && !BARCODE_PATTERN.test(trimmed)) return fail('invalid_barcode', { line: index });
			barcode = trimmed || null;
		}
		// With a discount, `price` is the amount before it and the line stores what was paid.
		const discount = line.discount === undefined || line.discount === null ? 0 : line.discount;
		if (typeof discount !== 'number' || !Number.isFinite(discount) || discount < 0 || roundMoney(discount) > roundMoney(line.price)) return fail('invalid_receipt_line', { line: index, field: 'discount' });
		let productId: string | null = null;
		if (line.productId !== undefined && line.productId !== null) {
			if (typeof line.productId !== 'string' || !line.productId.trim() || line.productId.length > 64) return fail('invalid_receipt_line', { line: index, field: 'productId' });
			productId = line.productId.trim();
		}
		let names: Partial<Record<ProductNameLocale, string>> | undefined;
		if (line.names !== undefined && line.names !== null) {
			if (typeof line.names !== 'object' || Array.isArray(line.names)) return fail('invalid_receipt_line', { line: index, field: 'names' });
			names = {};
			for (const locale of PRODUCT_NAME_LOCALES) {
				const value = (line.names as Record<string, unknown>)[locale];
				if (value === undefined || value === null) continue;
				if (typeof value !== 'string' || value.trim().length > 120) return fail('invalid_receipt_line', { line: index, field: 'names' });
				if (value.trim()) names[locale] = value.trim();
			}
		}
		let storeItemCode: string | null = null;
		if (line.storeItemCode !== undefined && line.storeItemCode !== null) {
			const code = typeof line.storeItemCode === 'string' ? line.storeItemCode.trim().toUpperCase() : '';
			if (!isStoreItemCode(code)) return fail('invalid_receipt_line', { line: index, field: 'storeItemCode' });
			storeItemCode = code;
		}
		lines.push({
			name, brand: brand.value, barcode, unit: unit.value,
			price: roundMoney(line.price - discount), discount: roundMoney(discount), quantity, productId,
			...(names && Object.keys(names).length ? { names } : {}),
			...(storeItemCode ? { storeItemCode } : {})
		});
	}
	return { ok: true, value: { storeName, purchasedAt, currency, lines, clientRequestId, source: source as ReceiptSource, language, ...(receiptNumber !== undefined ? { receiptNumber } : {}) } };
}

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;

export function findProductByBarcode(tx: Tx, userId: string, barcode: string): Product | undefined {
	return tx.select({ product: shoppingProducts }).from(shoppingProductBarcodes)
		.innerJoin(shoppingProducts, eq(shoppingProductBarcodes.productId, shoppingProducts.id))
		.where(and(eq(shoppingProductBarcodes.userId, userId), eq(shoppingProductBarcodes.barcode, barcode))).get()?.product
		?? tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, userId), eq(shoppingProducts.barcode, barcode))).get();
}

/** The user's product a shop article code was linked to, only within that same store. */
export function findProductByStoreCode(tx: Tx, userId: string, storeName: string | null | undefined, code: string | null | undefined) {
	const store = storeItemStoreKey(storeName);
	if (!store || !code) return undefined;
	return tx.select({ product: shoppingProducts }).from(shoppingStoreItemCodes)
		.innerJoin(shoppingProducts, and(eq(shoppingStoreItemCodes.productId, shoppingProducts.id), eq(shoppingProducts.userId, userId)))
		.where(and(eq(shoppingStoreItemCodes.userId, userId), eq(shoppingStoreItemCodes.storeKey, store), eq(shoppingStoreItemCodes.code, code))).get()?.product as Product | undefined;
}

export type UpsertReceiptLinesArgs = {
	userId: string;
	receiptId: string;
	storeName: string | null;
	purchasedAt: number;
	currency: ShoppingCurrency;
	lines: ReceiptLine[];
	createdAt: number;
	/**
	 * Normalised names of lines that belonged to products deleted from the catalog
	 * (receipt snapshots). On edit they are stored as snapshots again instead of
	 * re-creating the deleted product, unless the catalog has that product again.
	 */
	deletedProductNames?: Set<string>;
	/** Language of the receipt: names printed on it are remembered in this language. */
	language?: ProductNameLocale | null;
};

/**
 * A product of the catalog for a receipt name no exact or tolerant match found:
 * the name without sizes and till suffixes ("POIVRON TRICOLORE FLOWPACK" →
 * "POIVRON TRICOLORE"), then the generic product of the local dictionary in any of
 * the four languages ("TOMATE GRAPPE" → a product named Pomidory / Tomates...),
 * when the receipt's language is given.
 */
export function findProductForReceiptName(catalog: CatalogEntry[], name: string, locale: ProductNameLocale | null): { product: Product | null; generic: Record<ProductNameLocale, string> | null } {
	const search = receiptSearchName(name);
	if (search !== name.trim()) {
		const found = findMatchingShoppingProduct(catalog, { name: search, brand: null, unit: null, barcode: null })?.product;
		if (found) return { product: found, generic: null };
	}
	const generic = locale ? genericProductNames(search, locale) : null;
	if (!generic) return { product: null, generic: null };
	const keys = new Set(Object.values(generic).map(value => catalogNameKey(value)));
	const found = catalog.find(entry => keys.has(catalogNameKey(entry.name)))?.product ?? null;
	return { product: found, generic };
}

/**
 * Stores receipt lines as price observations (or snapshots), creating catalog
 * products for unknown names. A line with an unknown EAN whose name matches an
 * existing product throws barcode_name_conflict instead of silently attaching the code.
 */
/** Links a shop article code to the product within that store (the latest link wins). */
export function rememberStoreItemCode(tx: Tx, userId: string, storeName: string | null, code: string | null | undefined, productId: string, now: number) {
	const store = storeItemStoreKey(storeName);
	if (!store || !code) return;
	tx.insert(shoppingStoreItemCodes).values({ userId, storeKey: store, code, productId, updatedAt: now })
		.onConflictDoUpdate({ target: [shoppingStoreItemCodes.userId, shoppingStoreItemCodes.storeKey, shoppingStoreItemCodes.code], set: { productId, updatedAt: now } }).run();
}

export function upsertReceiptLines(tx: Tx, args: UpsertReceiptLinesArgs) {
	const { userId, receiptId, storeName, purchasedAt, currency, lines, createdAt } = args;
	// Keep the in-memory catalog current so repeated lines for a product created
	// earlier in this receipt do not create duplicates.
	// Alternative names count: a "Lait" line goes to the product "Mleko".
	const catalog: CatalogEntry[] = catalogEntries(tx, userId);
	let fallbackLocale: ProductNameLocale | null = null;
	for (const [index, line] of lines.entries()) {
		if (line.productId) {
			// Only the user's own catalog: another user's id is treated exactly like a missing one.
			const chosen = tx.select().from(shoppingProducts)
				.where(and(eq(shoppingProducts.id, line.productId), eq(shoppingProducts.userId, userId))).get() as Product | undefined;
			if (!chosen) throw new ShoppingApiError('invalid_receipt_line', 400, { line: index, field: 'productId' });
			if (line.barcode) {
				const owner = findProductByBarcode(tx, userId, line.barcode);
				if (owner && owner.id !== chosen.id) throw new ShoppingApiError('barcode_conflict', 409, { line: index, productId: owner.id, productName: owner.name });
				if (!owner) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId, productId: chosen.id, barcode: line.barcode, createdAt }).run();
			}
			tx.insert(shoppingPriceObservations).values({
				id: generateId(16), userId, productId: chosen.id, receiptId,
				storeName, price: line.price, quantity: line.quantity,
				unit: line.unit ?? chosen.unit, currency, purchasedAt, createdAt
			}).run();
			rememberStoreItemCode(tx, userId, storeName, line.storeItemCode, chosen.id, createdAt);
			continue;
		}
		// The shop's own article code first: an exact hit in the same store only.
		const byStoreCode = findProductByStoreCode(tx, userId, storeName, line.storeItemCode) as Product | undefined;
		const byBarcode = byStoreCode ? undefined : line.barcode ? findProductByBarcode(tx, userId, line.barcode) : undefined;
		const byName = byBarcode || byStoreCode ? undefined : findMatchingShoppingProduct(catalog, { name: line.name, brand: line.brand, unit: line.unit, barcode: null })?.product;
		if (line.barcode && !byBarcode && byName) {
			throw new ShoppingApiError('barcode_name_conflict', 409, { line: index, productId: byName.id, productName: byName.name });
		}
		let product = byStoreCode ?? byBarcode ?? byName;
		// The receipt's language, or the user's when the client did not say it.
		const receiptLocale = args.language ?? (fallbackLocale ??= userProductLocale(tx, userId));
		let generic: Record<ProductNameLocale, string> | null = null;
		if (!product && !line.barcode && !args.deletedProductNames?.has(normalizeShoppingProductName(line.name))) {
			// The dictionary only for a scanned receipt whose language is known; a name
			// typed by hand stays the product's name as it is.
			const found = findProductForReceiptName(catalog, line.name, args.language ? receiptLocale : null);
			generic = found.generic;
			if (found.product) {
				product = found.product;
				if (addReceiptName(tx, userId, found.product, receiptLocale, line.name, createdAt)) catalog.push(...entriesFor(found.product, [{ name: line.name }]));
			}
		}
		if (!product && !line.barcode && args.deletedProductNames?.has(normalizeShoppingProductName(line.name))) {
			tx.insert(shoppingReceiptItemSnapshots).values({
				id: generateId(16), userId, receiptId, productName: line.name, storeName,
				price: line.price, quantity: line.quantity, unit: line.unit, currency, purchasedAt, createdAt
			}).run();
			continue;
		}
		if (!product) {
			const productId = generateId(16);
			fallbackLocale ??= userProductLocale(tx, userId);
			// A generic name (dictionary, else the AI engine's) becomes the product's name in
			// the receipt's language; the printed name stays as a receipt name for matching.
			const names = generic ?? line.names ?? null;
			const baseName = names?.[receiptLocale] ?? null;
			const name = baseName ?? line.name;
			tx.insert(shoppingProducts).values({
				id: productId, userId, name, nameLocale: baseName ? receiptLocale : detectProductNameLocale(line.name, fallbackLocale),
				brand: line.brand, barcode: null, unit: line.unit, createdAt, updatedAt: createdAt
			}).run();
			if (line.barcode) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId, productId, barcode: line.barcode, createdAt }).run();
			product = tx.select().from(shoppingProducts).where(eq(shoppingProducts.id, productId)).get() as Product;
			if (generic) syncAutomaticNames(tx, userId, product, { rows: [], entries: catalog, now: createdAt });
			else if (line.names) addEngineNames(tx, userId, product, line.names, createdAt);
			else syncAutomaticNames(tx, userId, product, { rows: [], entries: catalog, now: createdAt });
			if (baseName) addReceiptName(tx, userId, product, receiptLocale, line.name, createdAt);
			catalog.push(...entriesFor(product!, tx.select().from(shoppingProductNames).where(and(eq(shoppingProductNames.productId, productId), eq(shoppingProductNames.userId, userId))).all()));
		}
		tx.insert(shoppingPriceObservations).values({
			id: generateId(16), userId, productId: product.id, receiptId,
			storeName, price: line.price, quantity: line.quantity,
			unit: line.unit ?? product.unit, currency, purchasedAt, createdAt
		}).run();
		rememberStoreItemCode(tx, userId, storeName, line.storeItemCode, product.id, createdAt);
	}
}
