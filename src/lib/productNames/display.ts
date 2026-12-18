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
