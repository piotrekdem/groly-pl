// Measuring stick for the receipt parser: real receipt photos read by Tesseract
// (fixtures/photo-*.tsv, word boxes with header ids blanked) against what is printed
// on them (fixtures/photo-expected.json). Used by benchmark.test.ts so that every
// change to the parser shows how many items, amounts, totals, dates and store
// names it gets right. Test-only: nothing here runs in the app.
import { existsSync, readFileSync } from 'node:fs';
import { parseTesseractTsv, receiptLinesOf } from '#lib/server/ocrEngine';
import { roundMoney } from '#lib/shoppingMoney';
import { parseReceiptText, type ParsedReceipt, type ReceiptWord } from './index';
import { findPriceColumn } from './priceColumn';
import { applyStripReread, needsStripReread } from './stripReread';

export type PhotoExpectation = {
	description: string;
	storeName: string;
	/** null: not readable on the photo, not scored. */
	purchasedAt: string | null;
	total: number;
	/** Item lines printed on the receipt. */
	lines: number;
	/** "Total 20 articles": pieces counted by the receipt, when printed. */
	articles: number | null;
	/** Amount paid for every item line (after its discount), in the printed order. */
	amounts: number[];
};

export type PhotoScore = {
	name: string;
	/** Item lines read / printed. */
	items: number;
	expectedItems: number;
	/** Printed item amounts found among the items read (each one used once). */
	amounts: number;
	/** Items read whose amount is not on the receipt. */
	wrongAmounts: number;
	/** Items kept with an empty price (the amount is printed but was not read). */
	missingAmounts: number;
	itemsTotal: number;
	total: number | null;
	totalOk: boolean;
	itemsTotalOk: boolean;
	dateOk: boolean;
	storeOk: boolean;
	/** The preview would ask for a second confirmation (total or count differs). */
	blocked: boolean;
	/** Blocked exactly when the items read do not add up to the printed total. */
	gateOk: boolean;
	purchasedAt: string | null;
	storeName: string | null;
};

const fixtureUrl = (file: string) => new URL(`./fixtures/${file}`, import.meta.url);

export function photoExpectations(): Record<string, PhotoExpectation> {
	return JSON.parse(readFileSync(fixtureUrl('photo-expected.json'), 'utf8'));
}

export function photoTsv(name: string): string {
	return readFileSync(fixtureUrl(`${name}.tsv`), 'utf8');
}

/** Words of the second, digits-only pass over the price column (fixtures/<name>.strip.tsv), when recorded. */
export function photoStripWords(name: string): ReceiptWord[] | null {
	const url = fixtureUrl(`${name}.strip.tsv`);
	if (!existsSync(url)) return null;
	return parseTesseractTsv(readFileSync(url, 'utf8')).flatMap(line => line.words);
}

/**
 * Reads a photo fixture the way the scan route reads a photo: the first pass, then,
 * when the draft needs it and `reread` is on, the second pass over the price column.
 */
export function parsePhoto(name: string, reread = true): ParsedReceipt {
	const lines = parseTesseractTsv(photoTsv(name));
	const parse = (input: typeof lines) => parseReceiptText(receiptLinesOf(input), { ocr: true });
	const draft = parse(lines);
	const strip = reread ? photoStripWords(name) : null;
	const column = strip && needsStripReread(draft) ? findPriceColumn(receiptLinesOf(lines)) : null;
	return strip && column ? applyStripReread(lines, draft, column, strip, parse).draft : draft;
}

export function scorePhoto(name: string, parsed: ParsedReceipt, expected: PhotoExpectation): PhotoScore {
	const left = [...expected.amounts];
	let amounts = 0, wrongAmounts = 0, missingAmounts = 0;
	for (const item of parsed.items) {
		if (item.priceMissing) { missingAmounts++; continue; }
		const at = left.findIndex(amount => Math.abs(amount - item.price) < 0.005);
		if (at >= 0) { amounts++; left.splice(at, 1); } else wrongAmounts++;
	}
	const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.005;
	const blocked = parsed.warnings.some(warning => warning.code === 'total_mismatch' || warning.code === 'item_count_mismatch' || warning.code === 'total_missing');
	const closes = near(parsed.itemsTotal, expected.total) && parsed.items.length === expected.lines;
	return {
		name,
		items: parsed.items.length,
		expectedItems: expected.lines,
		amounts,
		wrongAmounts,
		missingAmounts,
		itemsTotal: roundMoney(parsed.itemsTotal),
		total: parsed.total,
		totalOk: near(parsed.total, expected.total),
		itemsTotalOk: near(parsed.itemsTotal, expected.total),
		dateOk: expected.purchasedAt === null || parsed.purchasedAt === expected.purchasedAt,
		storeOk: (parsed.storeName ?? '').toLocaleUpperCase() === expected.storeName.toLocaleUpperCase(),
		blocked,
		gateOk: blocked !== closes,
		purchasedAt: parsed.purchasedAt,
		storeName: parsed.storeName
	};
}

export function runPhotoBenchmark(parse: (name: string) => ParsedReceipt = parsePhoto): PhotoScore[] {
	return Object.entries(photoExpectations()).map(([name, expected]) => scorePhoto(name, parse(name), expected));
}

/** One line per photo, for the test log and the stage reports. */
export function formatPhotoScores(scores: PhotoScore[]): string {
	const yes = (value: boolean) => (value ? 'tak' : 'nie');
	return scores.map(score => [
		score.name.padEnd(24),
		`pozycje ${score.items}/${score.expectedItems}`,
		`kwoty ${score.amounts}/${score.expectedItems} (błędne ${score.wrongAmounts}, puste ${score.missingAmounts})`,
		`suma pozycji ${score.itemsTotal.toFixed(2)}`,
		`Total ${yes(score.totalOk)}`,
		`domyka ${yes(score.itemsTotalOk)}`,
		`bramka ${score.blocked ? 'zatrzymuje' : 'przepuszcza'}${score.gateOk ? '' : ' (BŁĄD)'}`,
		`data ${yes(score.dateOk)} (${score.purchasedAt ?? '-'})`,
		`sklep ${yes(score.storeOk)} (${score.storeName ?? '-'})`
	].join(' | ')).join('\n');
}
