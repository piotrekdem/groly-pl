// Entry point of the local receipt text parser: country, language, currency, store,
// date, receipt number, items and totals from OCR lines. Rules cover Polish, French,
// English and German receipts, and the line-shape rules work as a general fallback
// for any other receipt. Pure function, no external services.
import { finishReceipt, findPurchaseDate, fixWeightTypos, keyText, normalizeLines, type ParsedReceipt, type ReceiptCountry, type ReceiptTextLine } from './common';
import { assignSectionsByLine, markHeadings } from './sections';
import { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findPrintedCount, findReceiptNumber, languageOfCountry } from './detect';
import { chooseReading, type ReceiptTemplate } from './strategies';
import { findStoreChain, findStoreName } from './stores';

export * from './common';
export { chooseReading, itemStatus, priceColumnOf, readingScore, readings, receiptLayout, type ItemStatus, type Reading, type ReadingStrategy, type ReceiptLayout, type ReceiptTemplate } from './strategies';
export { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findPrintedCount, findReceiptNumber, languageOfCountry } from './detect';

/**
 * Parses OCR text of a receipt. `country` forces the country (e.g. the user
 * corrected it); otherwise it is detected. An unknown country or currency is
 * reported as null with a `country_unknown` warning, never rejected. `ocr`: the
 * lines come from a photo (OCR typos are corrected; exact e-receipt text is not).
 * `template`: how the user's confirmed receipts of this store read best (a hint).
 */
export function parseReceiptText(input: ReceiptTextLine[] | string, options: { country?: ReceiptCountry | null; ocr?: boolean; template?: ReceiptTemplate | null } = {}): ParsedReceipt {
	// Department headings without ">>" ("NABIAŁ", "OBST & GEMÜSE") are marked so no reading takes them for items.
	const lines = markHeadings(normalizeLines(input));
	const chain = findStoreChain(lines);
	const printedCurrency = detectReceiptCurrency(lines);
	const country = options.country ?? detectReceiptCountry(lines, chain?.country ?? null, printedCurrency);
	const language = detectReceiptLanguage(lines) ?? languageOfCountry(country);
	// Polish fiscal receipts print the items after the "PARAGON FISKALNY" title.
	const title = lines.findIndex(line => /PARAGON\s*FISKALNY/u.test(keyText(line.text)));
	const printedCount = findPrintedCount(lines);
	// Line, price column and record readings compete; the one that holds together wins.
	const { parse: parsed, strategy } = chooseReading(lines, title + 1, printedCount, options.template ?? null);
	// Text read from a photo: weight typos at the end of names ("330q" -> "330G").
	if (options.ocr) for (const item of parsed.items) item.name = fixWeightTypos(item.name);
	// A VAT code printed in brackets after the name ("CREVETTE AMANO (2)").
	for (const item of parsed.items) {
		const vat = item.name.match(/\s*\(\s*([0-9A-G])\s*\)$/u);
		if (!vat || !/\p{L}{2}/u.test(item.name.slice(0, vat.index))) continue;
		item.name = item.name.slice(0, vat.index).trim();
		item.vatCode ??= vat[1];
	}
	// Every item takes the department heading printed above it.
	assignSectionsByLine(parsed.items, lines);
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
		deposit: parsed.deposit,
		printedCount,
		strategy
	}, lines, parsed.warnings);
}
