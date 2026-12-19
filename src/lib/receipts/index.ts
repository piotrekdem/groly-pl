// Entry point of the local receipt text parser: country, language, currency, store,
// date, receipt number, items and totals from OCR lines. Rules cover Polish, French,
// English and German receipts, and the line-shape rules work as a general fallback
// for any other receipt. Pure function, no external services.
import { finishReceipt, findPurchaseDate, keyText, normalizeLines, type ParsedReceipt, type ReceiptCountry, type ReceiptTextLine } from './common';
import { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findReceiptNumber, languageOfCountry } from './detect';
import { parseItems } from './items';
import { findStoreChain, findStoreName } from './stores';

export * from './common';
export { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findReceiptNumber, languageOfCountry } from './detect';

/**
 * Parses OCR text of a receipt. `country` forces the country (e.g. the user
 * corrected it); otherwise it is detected. An unknown country or currency is
 * reported as null with a `country_unknown` warning, never rejected.
 */
export function parseReceiptText(input: ReceiptTextLine[] | string, options: { country?: ReceiptCountry | null } = {}): ParsedReceipt {
	const lines = normalizeLines(input);
	const chain = findStoreChain(lines);
	const printedCurrency = detectReceiptCurrency(lines);
	const country = options.country ?? detectReceiptCountry(lines, chain?.country ?? null, printedCurrency);
	const language = detectReceiptLanguage(lines) ?? languageOfCountry(country);
	// Polish fiscal receipts print the items after the "PARAGON FISKALNY" title.
	const title = lines.findIndex(line => /PARAGON\s*FISKALNY/u.test(keyText(line.text)));
	const parsed = parseItems(lines, title + 1);
	return finishReceipt({
		country,
		language,
		currency: printedCurrency ?? currencyOfCountry(country),
		storeName: findStoreName(lines, chain),
		storeChain: chain?.name ?? null,
		purchasedAt: findPurchaseDate(lines),
		receiptNumber: findReceiptNumber(lines),
		items: parsed.items,
		total: parsed.total,
		deposit: parsed.deposit
	}, lines, parsed.warnings);
}
