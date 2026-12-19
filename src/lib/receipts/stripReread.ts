// Second reading of the price column of a receipt photo. The first OCR pass reads
// names and amounts together, and a faint or creased price column loses amounts
// ("1.7A", "•", nothing at all). Read again with only digits, separators and the
// euro / minus signs allowed, the same column comes out much cleaner. The words of
// that second pass fill the lines whose amount the first pass could not read; an
// amount the first pass did read is kept. A word the first pass missed altogether is
// added to the line at its height. Pure functions
// on word boxes; the OCR itself runs on the server (ocrEngine.ts).
import { LOW_CONFIDENCE, type ParsedReceipt, type ReceiptWord } from './common';
import { wordAmount, type PriceColumn } from './priceColumn';

/** Characters allowed in the second pass. */
export const STRIP_WHITELIST = '0123456789,.-€';
/** Confidence of a line filled by the second pass: below LOW_CONFIDENCE, so its item is checked. */
const FILLED_CONFIDENCE = LOW_CONFIDENCE - 1;
/** Confidence given to an amount whose separator had to be put back ("197" -> "1.97"). */
const RESTORED_CONFIDENCE = 50;

type WordLine = { text: string; confidence: number; words: ReceiptWord[] };

const centreX = (word: ReceiptWord) => word.left + word.width / 2;
const centreY = (word: ReceiptWord) => word.top + word.height / 2;
const inColumn = (word: ReceiptWord, column: PriceColumn) => centreX(word) >= column.left && centreX(word) <= column.right;

/**
 * A word of the second pass as an amount word: a separator lost on a three to five
 * digit number ("197", "1150") is put back before the cents, with a low confidence
 * so the row is shown to be checked. Null for words that are no amount at all.
 */
export function stripAmountWord(word: ReceiptWord): ReceiptWord | null {
	const text = word.text.replace(/^-?€|€$/gu, '');
	if (wordAmount(text) !== null) return { ...word, text };
	if (/^\d{3,5}$/u.test(text)) return { ...word, text: `${text.slice(0, -2)}.${text.slice(-2)}`, confidence: Math.min(word.confidence, RESTORED_CONFIDENCE) };
	return null;
}

function lineOf(words: ReceiptWord[]): WordLine {
	const sorted = [...words].sort((a, b) => a.left - b.left);
	return {
		text: sorted.map(word => word.text).join(' '),
		confidence: Math.round(sorted.reduce((sum, word) => sum + word.confidence, 0) / sorted.length),
		words: sorted
	};
}

/** Height of a line next to the price column: the centre of its rightmost word. */
function heightAtColumn(line: WordLine): number | null {
	if (!line.words.length) return null;
	return centreY(line.words.reduce((right, word) => word.left > right.left ? word : right));
}

/**
 * Lines of the first pass with unread amounts taken from the second. A second-pass
 * amount replaces the unreadable column words ("an", "{4") of the line at its height,
 * or joins that line when it had none there; an amount at no line's height becomes a
 * line of its own. A line whose amount the first pass read keeps it.
 */
export function mergeStripWords<L extends WordLine>(lines: L[], reread: ReceiptWord[], column: PriceColumn): WordLine[] {
	const merged: WordLine[] = lines.map(line => ({ text: line.text, confidence: line.confidence, words: [...line.words] }));
	const heights = lines.flatMap(line => line.words.map(word => word.height)).sort((a, b) => a - b);
	const height = heights[heights.length >> 1] || 1;
	const extra: ReceiptWord[] = [];
	const changed = new Set<number>();
	for (const raw of reread) {
		if (!inColumn(raw, column)) continue;
		const word = stripAmountWord(raw);
		if (!word) continue;
		const y = centreY(word);
		let best = -1;
		let distance = height * 0.6;
		merged.forEach((line, index) => {
			// A line with a column word is placed by that word, others by their rightmost word.
			const own = line.words.find(other => inColumn(other, column));
			const at = own ? centreY(own) : heightAtColumn(line);
			if (at !== null && Math.abs(at - y) < distance) { distance = Math.abs(at - y); best = index; }
		});
		if (best < 0) { extra.push(word); continue; }
		const line = merged[best];
		// An amount the first pass did read stays: the digits-only pass misreads too ("77.65" as "17.65").
		if (!changed.has(best) && line.words.some(other => inColumn(other, column) && wordAmount(other.text.replace(/€$/u, '')) !== null)) continue;
		// The first replacement clears the column; a second word on the same line joins it.
		const kept = changed.has(best) ? line.words : line.words.filter(other => !inColumn(other, column));
		// Filled by the second pass: shown to be checked against the receipt.
		merged[best] = { ...lineOf([...kept, word]), confidence: Math.min(lineOf([...kept, word]).confidence, FILLED_CONFIDENCE) };
		changed.add(best);
	}
	for (const word of extra) {
		const at = merged.findIndex(line => (heightAtColumn(line) ?? Infinity) > centreY(word));
		merged.splice(at < 0 ? merged.length : at, 0, { ...lineOf([word]), confidence: Math.min(word.confidence, FILLED_CONFIDENCE) });
	}
	return merged;
}

/** How many items lack a price, and how far the items are from the printed total. */
function standing(receipt: ParsedReceipt) {
	const missing = receipt.items.filter(item => item.priceMissing).length;
	const closes = receipt.total !== null && receipt.items.length > 0 && !receipt.warnings.some(warning => warning.code === 'total_mismatch');
	const distance = receipt.total === null ? Infinity : Math.abs(receipt.total - receipt.itemsTotal - (receipt.deposit ?? 0));
	return { missing, closes, distance };
}

/** Whether the receipt read with the second pass is better: it closes, or misses fewer prices without drifting further. */
export function rereadIsBetter(first: ParsedReceipt, second: ParsedReceipt): boolean {
	// The digits-only pass must not move the total: "TOTAL HT 108,04" read for "TOTAL TTC 116,32".
	if (first.total !== null && second.total !== first.total) return false;
	const a = standing(first);
	const b = standing(second);
	if (a.closes !== b.closes) return b.closes;
	if (b.missing !== a.missing) return b.missing < a.missing && b.distance <= a.distance + 0.01;
	return b.distance < a.distance - 0.01;
}

/** Whether a photo's draft is worth a second pass over its price column. */
export function needsStripReread(receipt: ParsedReceipt): boolean {
	if (!receipt.items.length) return false;
	return receipt.items.some(item => item.priceMissing) || receipt.warnings.some(warning => warning.code === 'total_mismatch');
}

/**
 * The draft after the second pass over the price column, when that pass reads
 * better; otherwise the first draft and its lines unchanged. `parse` reads lines
 * the way the first draft was read.
 */
export function applyStripReread<L extends WordLine>(lines: L[], draft: ParsedReceipt, column: PriceColumn, strip: ReceiptWord[], parse: (lines: WordLine[]) => ParsedReceipt): { lines: L[] | WordLine[]; draft: ParsedReceipt; improved: boolean } {
	const merged = mergeStripWords(lines, strip, column);
	const second = parse(merged);
	return rereadIsBetter(draft, second) ? { lines: merged, draft: second, improved: true } : { lines, draft, improved: false };
}
