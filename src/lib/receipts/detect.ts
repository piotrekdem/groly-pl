// Language, country, currency and receipt number of a receipt. Everything here
// is a hint: a missing, unreadable or invalid tax id never rejects a receipt,
// and an unknown country or currency stays null instead of failing.
import { keyText, type PrintedCount, type ReceiptCountry, type ReceiptCurrency, type ReceiptLanguage, type ReceiptTextLine } from './common';
import { COUNTRY_HINTS, DUTCH_MARKERS, LANGUAGE_COUNTRY, LANGUAGE_MARKERS, PRINTED_COUNT, RECEIPT_NUMBER } from './keywords';

const joined = (lines: ReceiptTextLine[]) => lines.map(line => keyText(line.text)).join('\n');
const count = (text: string, pattern: RegExp) => (text.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)) ?? []).length;

/** Language of the receipt keywords; null when no app language clearly wins. */
export function detectReceiptLanguage(lines: ReceiptTextLine[]): ReceiptLanguage | null {
	const text = joined(lines);
	const scores = (Object.entries(LANGUAGE_MARKERS) as Array<[ReceiptLanguage, RegExp[]]>)
		.map(([language, markers]) => [language, markers.filter(marker => marker.test(text)).length] as const)
		.sort((a, b) => b[1] - a[1]);
	const dutch = DUTCH_MARKERS.filter(marker => marker.test(text)).length;
	if (!scores[0][1] || scores[0][1] === scores[1][1] || dutch > scores[0][1]) return null;
	return scores[0][0];
}

const CURRENCIES: Array<[ReceiptCurrency, RegExp]> = [
	['PLN', /\bPLN\b|\bZL\b/u],
	['EUR', /€|\bEUR\b/u],
	['GBP', /£|\bGBP\b/u],
	['USD', /\$|\bUSD\b/u],
	['CHF', /\bCHF\b/u],
	['CZK', /\bCZK\b|\bKC\b/u]
];

/** Currency printed on the receipt (symbols and codes); null when none or a tie. */
export function detectReceiptCurrency(lines: ReceiptTextLine[]): ReceiptCurrency | null {
	const text = joined(lines);
	const scores = CURRENCIES.map(([code, pattern]) => [code, count(text, pattern)] as const).sort((a, b) => b[1] - a[1]);
	return scores[0][1] && scores[0][1] !== scores[1][1] ? scores[0][0] : null;
}

const EURO_COUNTRIES = new Set(['AT', 'BE', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MC', 'MT', 'NL', 'PT', 'SI', 'SK']);
const CURRENCY_COUNTRY: Record<string, ReceiptCountry> = { PLN: 'PL', GBP: 'GB', USD: 'US', CHF: 'CH', CZK: 'CZ' };

export function currencyOfCountry(country: ReceiptCountry | null): ReceiptCurrency | null {
	if (!country) return null;
	if (EURO_COUNTRIES.has(country)) return 'EUR';
	return ({ PL: 'PLN', GB: 'GBP', US: 'USD', CH: 'CHF', CZ: 'CZK' } as Record<string, ReceiptCurrency>)[country] ?? null;
}

export function languageOfCountry(country: ReceiptCountry | null): ReceiptLanguage | null {
	if (!country) return null;
	if (country === 'PL') return 'pl';
	if (['FR', 'BE', 'LU', 'MC'].includes(country)) return 'fr';
	if (['DE', 'AT', 'CH'].includes(country)) return 'de';
	if (['GB', 'IE', 'US', 'CA', 'AU', 'NZ', 'NL'].includes(country)) return 'en';
	return null;
}

/**
 * Country hint, strongest first: tax ids and fiscal titles, the store chain,
 * the currency, then the language of the keywords. Null when nothing points anywhere.
 */
export function detectReceiptCountry(lines: ReceiptTextLine[], chainCountry: ReceiptCountry | null = null, currency: ReceiptCurrency | null = detectReceiptCurrency(lines)): ReceiptCountry | null {
	const text = joined(lines);
	const hinted = COUNTRY_HINTS.find(([, pattern]) => pattern.test(text));
	if (hinted) return hinted[0];
	if (chainCountry) return chainCountry;
	if (currency && CURRENCY_COUNTRY[currency]) return CURRENCY_COUNTRY[currency];
	// Keywords alone are a weak hint: at least two of the same language are needed.
	const language = detectReceiptLanguage(lines);
	// One keyword is enough when the printed currency agrees ("MERCI" with EUR).
	if (language) {
		const markers = LANGUAGE_MARKERS[language].filter(marker => marker.test(text)).length;
		const country = LANGUAGE_COUNTRY[language];
		if (markers >= 2 || (currency !== null && currencyOfCountry(country) === currency)) return country;
	}
	return DUTCH_MARKERS.filter(marker => marker.test(text)).length >= 2 ? 'NL' : null;
}

const LONG_CODE = /^(?:[0-9A-F]{16,64}|[\d -]{12,40})$/u;

/**
 * Receipt or transaction number: a labelled one first ("TRANS-NO: 0110",
 * "Beleg-Nr. 4711", "Receipt #12", "Nr sys. 3460"), otherwise a long code
 * printed alone on its line (the transaction barcode digits).
 */
export function findReceiptNumber(lines: ReceiptTextLine[]): string | null {
	for (const pattern of RECEIPT_NUMBER) {
		for (const line of lines) {
			const match = keyText(line.text).match(pattern);
			const value = match?.[1]?.replace(/[\s]+/gu, '').replace(/[-/]+$/u, '');
			if (value && /\d/u.test(value)) return value.slice(0, 40);
		}
	}
	for (const line of lines) {
		const text = keyText(line.text).trim();
		if (!LONG_CODE.test(text) || /\d{1,2}[-./]\d{1,2}[-./]\d{2,4}/u.test(text)) continue;
		const value = /^[0-9A-F]+$/u.test(text) ? text : text.replace(/\D/gu, '');
		if (value.replace(/\D/gu, '').length >= 12 || /^[0-9A-F]{16,}$/u.test(value)) return value.slice(0, 64);
	}
	return null;
}

/**
 * Item count the receipt prints about itself, read bottom-up (the count sits next to
 * the total). A count of 0 or above 500 is an OCR slip and ignored.
 */
export function findPrintedCount(lines: ReceiptTextLine[]): PrintedCount | null {
	for (let index = lines.length - 1; index >= 0; index--) {
		const key = keyText(lines[index].text);
		for (const { kind, pattern } of PRINTED_COUNT) {
			const value = Number(key.match(pattern)?.[1]);
			if (Number.isInteger(value) && value > 0 && value <= 500) return { kind, value };
		}
	}
	return null;
}
