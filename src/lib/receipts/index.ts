// Entry point of the local receipt text parser: country, currency, store, date,
// items and totals from OCR lines. Pure function, no external services.
import { finishReceipt, findPurchaseDate, keyText, normalizeLines, type ParsedReceipt, type ReceiptCountry, type ReceiptTextLine } from './common';
import { parseFrenchItems } from './fr';
import { parsePolishItems } from './pl';
import { findStoreChain, findStoreName } from './stores';

export * from './common';

const POLISH_MARKERS: RegExp[] = [/PARAGON\s*FISKALNY/, /\bNIP\b/, /\bPTU\b/, /\bSUMA\s*PLN\b/, /\bPLN\b/, /\bZL\b/, /SPRZEDAZ\s*OPODATK/, /\bDO ZAPLATY\b/];
const FRENCH_MARKERS: RegExp[] = [/\bTVA\b/, /\bSIRET\b/, /\bTOTAL A PAYER\b/, /€/, /\bEUR\b/, /\bMERCI\b/, /\bTICKET\b/, /\bCB\b/, /\bMONTANT\b/];

/** Country from receipt keywords and the store chain; null when nothing points either way. */
export function detectReceiptCountry(lines: ReceiptTextLine[], chainCountry: ReceiptCountry | null = null): ReceiptCountry | null {
	const text = lines.map(line => keyText(line.text)).join('\n');
	const score = (markers: RegExp[]) => markers.filter(marker => marker.test(text)).length;
	const pl = score(POLISH_MARKERS) + (chainCountry === 'PL' ? 2 : 0);
	const fr = score(FRENCH_MARKERS) + (chainCountry === 'FR' ? 2 : 0);
	if (pl === fr) return chainCountry;
	return pl > fr ? 'PL' : 'FR';
}

/**
 * Parses OCR text of a Polish or French receipt. `country` forces the country
 * (e.g. the user corrected it); otherwise it is detected, and an unknown
 * country is read with the Polish rules and reported as `country_unknown`.
 */
export function parseReceiptText(input: ReceiptTextLine[] | string, options: { country?: ReceiptCountry | null } = {}): ParsedReceipt {
	const lines = normalizeLines(input);
	const chain = findStoreChain(lines);
	const country = options.country ?? detectReceiptCountry(lines, chain?.country ?? null);
	const parsed = country === 'FR' ? parseFrenchItems(lines) : parsePolishItems(lines);
	return finishReceipt({
		country,
		currency: country === 'PL' ? 'PLN' : country === 'FR' ? 'EUR' : null,
		storeName: findStoreName(lines, chain),
		storeChain: chain?.name ?? null,
		purchasedAt: findPurchaseDate(lines),
		items: parsed.items,
		total: parsed.total
	}, lines, parsed.warnings);
}
