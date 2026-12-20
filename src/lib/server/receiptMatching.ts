// Matches receipt lines to the user's own catalog, in this order:
// EAN code -> exact base or alternative name -> the tolerant product matcher.
// Every query is limited to the given userId.
import { matchCatalog } from '#lib/server/catalogMatch';
import type { ProductNameLocale } from '#lib/productNames/dictionary';
import { catalogEntries, type CatalogEntry } from '#lib/server/shoppingProductNames';
import { BARCODE_PATTERN } from '#lib/server/shoppingReceipts';
import { isValidGtin } from '#lib/receipts/qr';
import { dictionaryKey, type DictionaryEntry } from '#lib/receipts/nameDictionary';
import { shoppingPriceObservations, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { desc, eq } from 'drizzle-orm';

type Tx = any;

export type ReceiptMatchVia = 'store_code' | 'barcode' | 'name' | 'alias';

export type ReceiptMatch = { productId: string; productName: string; via: ReceiptMatchVia };
export type ReceiptMatchInput = { name: string; barcode?: string | null; storeItemCode?: string | null };

/**
 * An EAN printed inside an OCR line ("MLEKO 5900512300016 3,49C"); returns the code and
 * the name without it. Only a code with a valid GS1 check digit counts, and never one
 * of the receipt-level identifiers (transaction, register or terminal numbers, links).
 */
export function extractBarcode(name: string, receiptIds: ReadonlySet<string> = new Set()): { name: string; barcode: string | null } {
	if (/https?:|www\./iu.test(name)) return { name, barcode: null };
	const match = name.match(/(?<!\d)(\d{8}|\d{12,14})(?!\d)/u);
	if (!match || !BARCODE_PATTERN.test(match[1]) || !isValidGtin(match[1]) || receiptIds.has(match[1])) return { name, barcode: null };
	return { name: name.replace(match[0], ' ').replace(/\s{2,}/g, ' ').trim(), barcode: match[1] };
}

/** A preview line's catalog product, and the dictionary's generic names for its read name. */
export type ReceiptItemMatch = { match: ReceiptMatch | null; generic: Record<ProductNameLocale, string> | null };

/**
 * Matches the lines of a scan preview through the shared catalog match (the same
 * steps a save takes), so the preview shows the product the save will use. With
 * the receipt `locale`, a line no product matches still gets the generic names the
 * save would give it, to show them in the app language.
 */
export function matchReceiptItemsWithNames(tx: Tx, userId: string, items: ReceiptMatchInput[], storeName: string | null = null, locale: ProductNameLocale | null = null): ReceiptItemMatch[] {
	const entries: CatalogEntry[] = catalogEntries(tx, userId);
	return items.map(item => {
		const barcode = item.barcode && BARCODE_PATTERN.test(item.barcode) ? item.barcode : null;
		const { product, via, generic } = matchCatalog(tx, userId, { name: item.name, barcode, storeName, storeItemCode: item.storeItemCode, locale }, entries);
		if (!product || !via) return { match: null, generic: barcode ? null : generic };
		return { match: { productId: product.id, productName: product.name, via: via === 'search_name' || via === 'dictionary' ? 'alias' : via }, generic };
	});
}

export function matchReceiptItems(tx: Tx, userId: string, items: ReceiptMatchInput[], storeName: string | null = null, locale: ProductNameLocale | null = null): Array<ReceiptMatch | null> {
	return matchReceiptItemsWithNames(tx, userId, items, storeName, locale).map(result => result.match);
}

/** Most names of old receipts read into the dictionary (newest first). */
const DICTIONARY_RECEIPT_NAMES = 1000;

/**
 * The user's local name dictionary: base and alternative names of their products and
 * the names kept from earlier receipts, with the names bought at `storeName` marked.
 * Only the given user's rows are read.
 */
export function receiptNameDictionary(tx: Tx, userId: string, storeName: string | null): DictionaryEntry[] {
	const store = storeName ? dictionaryKey(storeName) : '';
	const atStore = new Set<string>();
	if (store) {
		const seen = tx.select({ productId: shoppingPriceObservations.productId, storeName: shoppingPriceObservations.storeName })
			.from(shoppingPriceObservations).where(eq(shoppingPriceObservations.userId, userId)).all() as Array<{ productId: string; storeName: string | null }>;
		for (const row of seen) if (row.storeName && dictionaryKey(row.storeName) === store) atStore.add(row.productId);
	}
	const entries: DictionaryEntry[] = catalogEntries(tx, userId).map(entry => ({ name: entry.name, productId: entry.product.id, sameStore: atStore.has(entry.product.id) }));
	const kept = tx.select({ name: shoppingReceiptItemSnapshots.productName, storeName: shoppingReceiptItemSnapshots.storeName })
		.from(shoppingReceiptItemSnapshots).where(eq(shoppingReceiptItemSnapshots.userId, userId))
		.orderBy(desc(shoppingReceiptItemSnapshots.purchasedAt)).limit(DICTIONARY_RECEIPT_NAMES).all() as Array<{ name: string; storeName: string | null }>;
	for (const row of kept) entries.push({ name: row.name, productId: null, sameStore: Boolean(store) && row.storeName !== null && dictionaryKey(row.storeName) === store });
	return entries;
}
