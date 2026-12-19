// Layout strategies of the item part of a receipt. Each strategy reads the same lines
// its own way; one scoring function picks the reading that holds together best.
//  - lines:        one item per line, the amount at its end (e-receipts, clean photos);
//  - price_column: names aligned to the amounts of the right-hand price column (photos);
//  - records:      multi-line records ("4X code name", or the name with a code line under it).
import { printedCountFits, type ParsedReceiptItem, type PrintedCount, type ReceiptTextLine } from './common';
import { parseItems, type ItemsParse } from './items';
import { closesOn, parseByPriceColumn } from './priceColumn';
import { parseByRecords } from './tableLayout';

export type ReadingStrategy = 'lines' | 'price_column' | 'records';
export type Reading = { strategy: ReadingStrategy; parse: ItemsParse; score: number };

/** A reading other than the line parser must beat it by this much to be chosen. */
const ALTERNATIVE_MARGIN = 0.5;

/**
 * How well a reading of the items holds together: closing on the printed total
 * matters most, then the printed item count, how far off the total it is, the
 * number of items with a price, then the items whose own arithmetic checks out.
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

/** Every reading a strategy could make of the lines, the line parser first. */
export function readings(lines: ReceiptTextLine[], startAt: number, printedCount: PrintedCount | null): Reading[] {
	const byLines = parseItems(lines, startAt);
	const found: Reading[] = [{ strategy: 'lines', parse: byLines, score: readingScore(byLines, printedCount) }];
	const others: [ReadingStrategy, ItemsParse | null][] = [
		['records', parseByRecords(lines, startAt, byLines.total)],
		['price_column', parseByPriceColumn(lines, startAt, byLines.total)]
	];
	for (const [strategy, parse] of others) {
		if (!parse) continue;
		// Deposits and the warnings about the totals come from the line parser.
		const merged = { ...parse, deposit: parse.deposit || byLines.deposit, warnings: byLines.warnings.filter(warning => warning.code !== 'discount_without_item') };
		found.push({ strategy, parse: merged, score: readingScore(merged, printedCount) });
	}
	return found;
}

/** The reading to use: the line parser unless another strategy clearly holds together better. */
export function chooseReading(lines: ReceiptTextLine[], startAt: number, printedCount: PrintedCount | null): Reading {
	const [byLines, ...others] = readings(lines, startAt, printedCount);
	let chosen = byLines;
	let best = byLines.score + ALTERNATIVE_MARGIN;
	for (const reading of others) {
		if (reading.score <= best) continue;
		best = reading.score;
		chosen = reading;
	}
	return chosen;
}

export type ItemStatus = 'ok' | 'check' | 'missing';

/**
 * Traffic light of a read item: missing (red) when its amount could not be read,
 * check (yellow) when the reading is uncertain or was restored, ok (green) otherwise.
 */
export function itemStatus(item: Pick<ParsedReceiptItem, 'priceMissing' | 'lowConfidence' | 'arithmetic'>): ItemStatus {
	if (item.priceMissing) return 'missing';
	if (item.lowConfidence || item.arithmetic === 'restored' || item.arithmetic === 'failed') return 'check';
	return 'ok';
}
