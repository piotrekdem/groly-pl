// Shared money helpers for the shopping price hub. Pure functions, no network.

export const SHOPPING_CURRENCIES = ['PLN', 'EUR'] as const;
export type ShoppingCurrency = typeof SHOPPING_CURRENCIES[number];

export function isShoppingCurrency(value: unknown): value is ShoppingCurrency {
	return typeof value === 'string' && (SHOPPING_CURRENCIES as readonly string[]).includes(value);
}

/** Accepts "pln"/" EUR " from clients; returns null for anything else. */
export function parseShoppingCurrency(value: unknown): ShoppingCurrency | null {
	const normalized = typeof value === 'string' ? value.trim().toUpperCase() : '';
	return isShoppingCurrency(normalized) ? normalized : null;
}

/** Currency used when nothing else is known: PLN for Polish, EUR otherwise. */
export function defaultShoppingCurrency(language: string): ShoppingCurrency {
	return language === 'pl' ? 'PLN' : 'EUR';
}

/**
 * Price of one unit for a line paid `price` for `quantity` units.
 * 7,00 for 0,35 kg is 20,00 per kg. Returns null when the quantity is unknown.
 */
export function unitPrice(price: number, quantity: number): number | null {
	if (!Number.isFinite(price) || !Number.isFinite(quantity) || quantity <= 0) return null;
	return price / quantity;
}

/** Rounds to whole cents, half away from zero, without binary float drift (1.005 -> 1.01). */
export function roundMoney(value: number): number {
	if (!Number.isFinite(value)) return 0;
	const sign = value < 0 ? -1 : 1;
	const rounded = Number(`${Math.round(Number(`${Math.abs(value)}e2`))}e-2`) * sign;
	return Object.is(rounded, -0) ? 0 : rounded;
}

/** Sum of amounts, rounded to cents. */
export function sumMoney(values: number[]): number {
	return roundMoney(values.reduce((sum, value) => sum + value, 0));
}

const NUMBER_LOCALES: Record<string, string> = { pl: 'pl-PL', fr: 'fr-FR', en: 'en-GB', de: 'de-DE' };

/** BCP 47 locale for number and currency formatting in the app language. */
export function numberLocale(language: string): string {
	return NUMBER_LOCALES[language] ?? 'en-GB';
}

/** Formats an amount in its own currency using the app language ("12,50 zł", "12,50 €", "€12.50"). */
export function formatMoney(value: number, currency: string, language: string): string {
	const code = parseShoppingCurrency(currency) ?? 'EUR';
	return new Intl.NumberFormat(numberLocale(language), { style: 'currency', currency: code }).format(value);
}

/** Formats a quantity in the app language ("0,35"). */
export function formatQuantity(value: number, language: string): string {
	return new Intl.NumberFormat(numberLocale(language), { maximumFractionDigits: 3 }).format(value);
}
