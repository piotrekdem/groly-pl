// The one way a name finds its product in the user's own catalog, before a new
// product is created: for receipt lines (AI engines, Azure, QR, the built-in
// reading), the scan preview and shopping-list entries alike. In this order:
// 1. the shop's article code, exact and in the same store (shopping_store_item_codes);
// 2. the EAN;
// 3. the same base or alternative name, any language (shopping_product_names,
//    names read from receipts included), then the tolerant matcher;
// 4. the name without sizes and till suffixes ("POIVRON TRICOLORE FLOWPACK");
// 5. the generic product of the local PL/FR/EN/DE dictionary ("TOMATE GRAPPE" →
//    a product named Pomidory / Tomates / Tomatoes / Tomaten).
// Steps 4 and 5 are skipped for a line with an EAN (a code decides there).
// Only the given userId's rows are read.
import { shoppingProducts } from '#lib/db/schema';
import type { ProductNameLocale } from '#lib/productNames/dictionary';
import { receiptSearchName } from '#lib/productNames/receiptName';
import { genericProductNames } from '#lib/productNames/translate';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import type { CatalogEntry } from '#lib/server/shoppingProductNames';
import { findProductByBarcode, findProductByStoreCode } from '#lib/server/shoppingReceipts';
import { catalogNameKey } from '#lib/shoppingVoiceParser';

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;

export type CatalogMatchVia = 'store_code' | 'barcode' | 'name' | 'alias' | 'search_name' | 'dictionary';
export type CatalogMatchInput = {
	name: string; brand?: string | null; unit?: string | null; barcode?: string | null;
	storeName?: string | null; storeItemCode?: string | null;
	/** Language the name is written in; the dictionary is used only when it is known. */
	locale?: ProductNameLocale | null;
	/** false: only codes and the name itself (no cleaned or generic name). */
	loose?: boolean;
};
export type CatalogMatch = {
	product: Product | null; via: CatalogMatchVia | null;
	/** The dictionary's generic names of the name, also when no product carries them yet. */
	generic: Record<ProductNameLocale, string> | null;
};

export function matchCatalog(tx: Tx, userId: string, input: CatalogMatchInput, catalog: CatalogEntry[]): CatalogMatch {
	const found = (product: Product | null | undefined, via: CatalogMatchVia, generic: CatalogMatch['generic'] = null): CatalogMatch =>
		({ product: product ?? null, via: product ? via : null, generic });
	const byCode = findProductByStoreCode(tx, userId, input.storeName, input.storeItemCode);
	if (byCode) return found(byCode, 'store_code');
	if (input.barcode) {
		const byBarcode = findProductByBarcode(tx, userId, input.barcode);
		if (byBarcode) return found(byBarcode, 'barcode');
	}
	const key = catalogNameKey(input.name);
	if (key && !input.brand) {
		// Base names first, so a base name wins over another product's alternative name.
		const base = catalog.find(entry => entry.name === entry.product.name && catalogNameKey(entry.name) === key);
		if (base) return found(base.product, 'name');
		const alias = catalog.find(entry => entry.name !== entry.product.name && catalogNameKey(entry.name) === key);
		if (alias) return found(alias.product, 'alias');
	}
	const fuzzy = findMatchingShoppingProduct(catalog, { name: input.name, brand: input.brand ?? null, unit: input.unit ?? null, barcode: null });
	if (fuzzy) return found(fuzzy.product, fuzzy.name === fuzzy.product.name ? 'name' : 'alias');
	if (input.barcode || input.loose === false) return found(null, 'name');
	const search = receiptSearchName(input.name);
	if (search !== input.name.trim()) {
		const bySearch = findMatchingShoppingProduct(catalog, { name: search, brand: null, unit: null, barcode: null });
		if (bySearch) return found(bySearch.product, 'search_name');
	}
	const generic = input.locale ? genericProductNames(search, input.locale) : null;
	if (!generic) return found(null, 'name');
	const keys = new Set(Object.values(generic).map(value => catalogNameKey(value)));
	return found(catalog.find(entry => keys.has(catalogNameKey(entry.name)))?.product, 'dictionary', generic);
}
