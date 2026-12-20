// Shared by server and client: the name of a product in the app language.
import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from './dictionary';
import { isKnownInLocale, translateProductName } from './translate';
export type LocalizedNameSource = { name: string; nameLocale?: string | null; names?: { locale: string; name: string }[] };

/** Name in the requested language, falling back to the base name. */
export function localizedProductName(product: LocalizedNameSource, locale: string | null | undefined, rows = product.names): string {
	if (!locale || product.nameLocale === locale) return product.name;
	return rows?.find(row => row.locale === locale)?.name ?? product.name;
}

/** Base name plus every alternative name, without repeats. */
export function allProductNames(product: LocalizedNameSource, rows = product.names): string[] {
	return [...new Set([product.name, ...(rows ?? []).map(row => row.name)])];
}

/** A catalog product as the shopping list needs it to show item names (no ids). */
export type DisplayNameEntry = { name: string; nameLocale?: string | null; names?: { locale: string; name: string }[]; category?: string | null; categorySource?: string | null };

/**
 * Index from every language name of every product to that product. Entries come
 * in priority order (the viewer's own catalog first); the first one wins a key.
 */
export function buildDisplayNameIndex(entries: DisplayNameEntry[], keyOf: (value: string) => string): Map<string, DisplayNameEntry> {
	const index = new Map<string, DisplayNameEntry>();
	for (const entry of entries) {
		for (const name of allProductNames(entry)) {
			const key = keyOf(name);
			if (key && !index.has(key)) index.set(key, entry);
		}
	}
	return index;
}

/**
 * Name of a list item for the viewer: the matched product's name in `locale`, its
 * base name when that language has no name, or the stored text when no product
 * matches. The stored item text itself is never changed.
 */
export function resolveItemDisplayName(index: Map<string, DisplayNameEntry>, itemName: string, locale: string | null | undefined, keyOf: (value: string) => string): string {
	const entry = index.get(keyOf(itemName));
	return entry ? localizedProductName(entry, locale) : dictionaryDisplayName(itemName, locale);
}

/**
 * A name no catalog product has, in `locale` through the local dictionary ("Ser" →
 * "Fromage"), only when every word is known; otherwise the text as written. For
 * display only: the stored text is never changed.
 */
export function dictionaryDisplayName(name: string, locale: string | null | undefined): string {
	if (!locale || !(PRODUCT_NAME_LOCALES as readonly string[]).includes(locale)) return name;
	const target = locale as ProductNameLocale;
	if (isKnownInLocale(name, target)) return name;
	for (const from of PRODUCT_NAME_LOCALES) {
		if (from === target || !isKnownInLocale(name, from)) continue;
		const translated = translateProductName(name, from, target);
		if (translated) return translated;
	}
	return name;
}

/** An estimate line in `locale`: its product's name when it has the same name, else the dictionary's. */
export function estimateLineName(line: { name: string; match?: { names?: LocalizedNameSource } | null }, locale: string | null | undefined): string {
	return line.match?.names ? localizedProductName(line.match.names, locale) : dictionaryDisplayName(line.name, locale);
}
