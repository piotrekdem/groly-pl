// The language a receipt is printed in, for a scan whose language nobody chose and
// the parser could not tell (an AI reading, a QR link, a header OCR could not read).
// Only names read from the receipt use it, to find their dictionary entry; a name
// typed by the user is never looked up by it.
import { receiptSearchName } from '#lib/productNames/receiptName';
import { headNounLocales } from '#lib/productNames/translate';
import type { ReceiptCountry, ReceiptCurrency, ReceiptLanguage, ReceiptTextLine } from './common';
import { detectReceiptLanguage, languageOfCountry } from './detect';
import { findStoreChain } from './stores';

export type ReceiptLanguageHints = {
	/** Language already known (parser, engine or the user): it wins. */
	language?: ReceiptLanguage | null;
	country?: ReceiptCountry | null;
	storeName?: string | null;
	currency?: ReceiptCurrency | null;
	/** Text lines of the receipt (OCR, PDF, e-mail), for its keywords. */
	lines?: ReceiptTextLine[];
	/** Item names read from the receipt. */
	itemNames?: string[];
};

/** Currencies used in one app language only (EUR and CHF are shared). */
const CURRENCY_LANGUAGE: Record<string, ReceiptLanguage> = { PLN: 'pl', GBP: 'en', USD: 'en' };

/**
 * The receipt language, strongest hint first: a known language, the country, the
 * store chain ("E.Leclerc" → fr), the currency (PLN → pl), the receipt keywords,
 * then the item names whose head noun only one language's dictionary knows
 * ("AROME VANILLE", "CHAMPIGNON DE PARIS" → fr). Null when nothing points anywhere.
 */
export function inferReceiptLanguage(hints: ReceiptLanguageHints): ReceiptLanguage | null {
	if (hints.language) return hints.language;
	const byCountry = languageOfCountry(hints.country ?? null);
	if (byCountry) return byCountry;
	const store = hints.storeName?.trim();
	const chain = store ? findStoreChain([{ text: store }]) : null;
	const byChain = languageOfCountry(chain?.country ?? null);
	if (byChain) return byChain;
	const byCurrency = hints.currency ? CURRENCY_LANGUAGE[hints.currency.toUpperCase()] : undefined;
	if (byCurrency) return byCurrency;
	const byKeywords = hints.lines?.length ? detectReceiptLanguage(hints.lines) : null;
	if (byKeywords) return byKeywords;
	return languageOfItemNames(hints.itemNames ?? []);
}

/** The language most item names belong to alone; null on a tie or when none does. */
export function languageOfItemNames(names: string[]): ReceiptLanguage | null {
	const scores = new Map<ReceiptLanguage, number>();
	for (const name of names) {
		const locales = headNounLocales(receiptSearchName(name) || name);
		if (locales.length === 1) scores.set(locales[0], (scores.get(locales[0]) ?? 0) + 1);
	}
	const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
	if (!ranked.length || (ranked[1] && ranked[1][1] === ranked[0][1])) return null;
	return ranked[0][0];
}
