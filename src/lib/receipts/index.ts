// Entry point of the local receipt text parser: country, language, currency, store,
// date, receipt number, items and totals from OCR lines. Rules cover Polish, French,
// English and German receipts, and the line-shape rules work as a general fallback
// for any other receipt. Pure function, no external services.
import { finishReceipt, findPurchaseDate, printedCountFits, type PrintedCount, fixWeightTypos, keyText, normalizeLines, type ParsedReceipt, type ReceiptCountry, type ReceiptTextLine } from './common';
import { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findPrintedCount, findReceiptNumber, languageOfCountry } from './detect';
import { parseItems, type ItemsParse } from './items';
import { closesOn, parseByPriceColumn } from './priceColumn';
import { parseByRecords } from './tableLayout';
import { findStoreChain, findStoreName } from './stores';

export * from './common';
export { currencyOfCountry, detectReceiptCountry, detectReceiptCurrency, detectReceiptLanguage, findPrintedCount, findReceiptNumber, languageOfCountry } from './detect';

/**
 * Parses OCR text of a receipt. `country` forces the country (e.g. the user
 * corrected it); otherwise it is detected. An unknown country or currency is
 * reported as null with a `country_unknown` warning, never rejected. `ocr`: the
 * lines come from a photo (OCR typos are corrected; exact e-receipt text is not).
 */
export function parseReceiptText(input: ReceiptTextLine[] | string, options: { country?: ReceiptCountry | null; ocr?: boolean } = {}): ParsedReceipt {
	const lines = normalizeLines(input);
	const chain = findStoreChain(lines);
	const printedCurrency = detectReceiptCurrency(lines);
	const country = options.country ?? detectReceiptCountry(lines, chain?.country ?? null, printedCurrency);
	const language = detectReceiptLanguage(lines) ?? languageOfCountry(country);
	// Polish fiscal receipts print the items after the "PARAGON FISKALNY" title.
	const title = lines.findIndex(line => /PARAGON\s*FISKALNY/u.test(keyText(line.text)));
	const printedCount = findPrintedCount(lines);
	const byLines = parseItems(lines, title + 1);
	// A photo with word boxes is also read through its price column; that reading is
	// kept only when it adds up better.
	const alternatives = [parseByRecords(lines, title + 1, byLines.total), parseByPriceColumn(lines, title + 1, byLines.total)]
		.filter((parse): parse is ItemsParse => parse !== null);
	let parsed = byLines;
	let best = readingScore(byLines, printedCount) + 0.5;
	for (const candidate of alternatives) {
		const score = readingScore(candidate, printedCount);
		if (score <= best) continue;
		best = score;
		parsed = { ...candidate, deposit: candidate.deposit || byLines.deposit, warnings: byLines.warnings.filter(warning => warning.code !== 'discount_without_item') };
	}
	// Text read from a photo: weight typos at the end of names ("330q" -> "330G").
	if (options.ocr) for (const item of parsed.items) item.name = fixWeightTypos(item.name);
	// A VAT code printed in brackets after the name ("CREVETTE AMANO (2)").
	for (const item of parsed.items) {
		const vat = item.name.match(/\s*\(\s*([0-9A-G])\s*\)$/u);
		if (!vat || !/\p{L}{2}/u.test(item.name.slice(0, vat.index))) continue;
		item.name = item.name.slice(0, vat.index).trim();
		item.vatCode ??= vat[1];
	}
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
		printedCount
	}, lines, parsed.warnings);
}

/**
 * How well a reading of the items holds together: closing on the printed total
 * counts most, then the printed item count, then the distance to the total and
 * the number of items with a price, then the items whose own arithmetic checks out.
 */
export function readingScore(parse: ItemsParse, printedCount: PrintedCount | null): number {
	const { closes, distance } = closesOn(parse);
	const priced = parse.items.filter(item => !item.priceMissing).length;
	const missing = parse.items.length - priced;
	let score = (closes ? 100 : 0) + priced * 0.2 - missing * 0.1;
	// Quantity x unit price = amount, checked on the receipt itself, settles a tie.
	score += parse.items.filter(item => item.arithmetic === 'ok').length * 0.3;
	if (printedCount && parse.items.length && printedCountFits(printedCount, parse.items)) score += 20;
	if (parse.total !== null && !closes) score -= Math.min(10, (distance / Math.max(parse.total, 1)) * 10);
	return score;
}
