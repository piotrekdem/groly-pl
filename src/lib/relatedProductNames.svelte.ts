// Other names of the same catalog product (alternative names from
// shopping_product_names, as /api/shopping-hub/display-names returns them), used
// by the category resolver: "Poireau" in a French list lands where its Polish
// catalog name "Por" does. Kept in reactive state so categories update once the
// names arrive. Nothing leaves the browser.
import { allProductNames, type DisplayNameEntry } from '#lib/productNames/display';
import { normalizeProductText } from '#lib/productText';

let index = $state.raw(new Map<string, string[]>());
/** Category of the catalog product a name belongs to; `manual` when the user chose it. */
export type CatalogCategory = { category: string; manual: boolean };
let categories = $state.raw(new Map<string, CatalogCategory>());

/** Replaces the known products (own catalog first; the first product wins a name). */
export function setRelatedProductNames(entries: DisplayNameEntry[]): void {
	const next = new Map<string, string[]>();
	const nextCategories = new Map<string, CatalogCategory>();
	for (const entry of entries) {
		const names = allProductNames(entry);
		for (const name of names) {
			const key = normalizeProductText(name);
			if (key && !next.has(key)) {
				next.set(key, names.filter(other => other !== name));
				if (entry.category) nextCategories.set(key, { category: entry.category, manual: entry.categorySource === 'manual' });
			}
		}
	}
	index = next;
	categories = nextCategories;
}

/** The catalog category of the product called `name`, or null. */
export function catalogCategoryOf(name: string): CatalogCategory | null {
	return categories.get(normalizeProductText(name)) ?? null;
}

/** Other names of the product called `name`, or none. */
export function relatedProductNamesOf(name: string): string[] {
	return index.get(normalizeProductText(name)) ?? [];
}
