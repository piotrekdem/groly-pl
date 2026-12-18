// Shared by server and client: the name of a product in the app language.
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
export type DisplayNameEntry = { name: string; nameLocale?: string | null; names?: { locale: string; name: string }[] };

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
	return entry ? localizedProductName(entry, locale) : itemName;
}
