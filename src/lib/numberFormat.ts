/** Format numeric values using the active interface locale. */
export function formatLocalizedNumber(
	value: number,
	locale: string,
	options: Intl.NumberFormatOptions = {}
): string {
	return new Intl.NumberFormat(locale, options).format(value);
}
