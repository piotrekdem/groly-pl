// Category of a catalog product, from the same local PL/FR/EN/DE rules the shopping
// list uses (src/lib/categories.ts, src/lib/itemResolver.ts). Only existing
// category keys come out; nothing is sent anywhere.
import { CATEGORY_LABELS, isValidCategoryKey, resolveItem } from '#lib/categories';
import { receiptSearchName } from '#lib/productNames/receiptName';

export type CategoryName = { name: string; locale?: string | null };

/**
 * The first category the rules are sure of for one of the product's names (base
 * name first, then its other languages, then names printed on receipts without
 * sizes and till words). Null when no name is recognised.
 */
export function detectProductCategory(names: CategoryName[]): string | null {
	const tried = new Set<string>();
	for (const { name, locale } of names) {
		for (const text of [name, receiptSearchName(name)]) {
			const key = `${locale ?? ''}|${text.trim().toLocaleLowerCase()}`;
			if (!text.trim() || tried.has(key)) continue;
			tried.add(key);
			const resolution = resolveItem(text, null, locale ?? null);
			if (resolution.confidence !== 'low' && resolution.categoryKey !== 'default' && isValidCategoryKey(resolution.categoryKey)) return resolution.categoryKey;
		}
	}
	return null;
}

/** Category label in the app language; the key itself for an unknown key. */
export function categoryLabel(key: string, locale: string): string {
	const labels = CATEGORY_LABELS[key];
	return labels ? labels[locale as 'pl' | 'fr' | 'en' | 'de'] ?? labels.en : key;
}
