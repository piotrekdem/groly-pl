import { describe, expect, it } from 'vitest';
import { groupWordsIntoLines, slopeField, textSlope, type KeyedWord } from './ocrLines';

// A creased receipt photographed about 3.4° off: each line drops 0.06 px per px to
// the right. Tesseract reads the names (left) and the prices (right, x = 620) as two
// blocks; at this slant a price sits closer to the next name than to its own.
const SLOPE = 0.06;
const SPACING = 40;
const HEIGHT = 24;

function receiptWords(rows: Array<[string[], string]>, slope = SLOPE): KeyedWord[] {
	const words: KeyedWord[] = [];
	rows.forEach(([names, price], row) => {
		let left = 20;
		for (const text of names) {
			const width = text.length * 14;
			words.push({ text, confidence: 90, left, top: Math.round(100 + row * SPACING + slope * (left + width / 2) - HEIGHT / 2), width, height: HEIGHT, group: `1.1.${row}` });
			left += width + 16;
		}
		if (price) {
			const width = price.length * 14;
			words.push({ text: price, confidence: 88, left: 620, top: Math.round(100 + row * SPACING + slope * (620 + width / 2) - HEIGHT / 2), width, height: HEIGHT, group: `2.1.${row}` });
		}
	});
	return words;
}

const ROWS: Array<[string[], string]> = [
	[['LAIT', 'DEMI', 'ECREME', 'UHT'], '1,98'],
	[['2', 'X', '0,99'], ''],
	[['PAIN', 'DE', 'MIE', 'COMPLET'], '1,49'],
	[['CREME', 'FRAICHE', '20CL'], '1,25'],
	[['CAROTTES', 'VRAC', 'SACHET'], '1,11'],
	[['TOTAL'], '5,83']
];

describe('grouping OCR words into lines', () => {
	it('measures the slant from the words Tesseract kept on one line', () => {
		expect(textSlope(receiptWords(ROWS))).toBeCloseTo(SLOPE, 2);
		expect(textSlope(receiptWords(ROWS, -0.03))).toBeCloseTo(-0.03, 2);
		expect(textSlope(receiptWords(ROWS, 0))).toBeCloseTo(0, 3);
	});

	it('keeps every price on the line of its own name on a slanted photo', () => {
		const lines = groupWordsIntoLines(receiptWords(ROWS));
		expect(lines.map(line => line.text)).toEqual([
			'LAIT DEMI ECREME UHT 1,98', '2 X 0,99', 'PAIN DE MIE COMPLET 1,49', 'CREME FRAICHE 20CL 1,25', 'CAROTTES VRAC SACHET 1,11', 'TOTAL 5,83'
		]);
		expect(lines[0].confidence).toBe(90);
	});

	it('would shift the price column by one line without the slant correction', () => {
		const lines = groupWordsIntoLines(receiptWords(ROWS), 0);
		expect(lines.map(line => line.text)).not.toContain('PAIN DE MIE COMPLET 1,49');
		expect(lines.map(line => line.text)).toContain('CREME FRAICHE 20CL 1,49');
	});

	it('works the same when the photo is slanted the other way', () => {
		const lines = groupWordsIntoLines(receiptWords(ROWS, -0.05));
		expect(lines.map(line => line.text)[3]).toBe('CREME FRAICHE 20CL 1,25');
	});

	it('does not merge two words stacked above each other', () => {
		const words: KeyedWord[] = [
			{ text: 'A', confidence: 90, left: 10, top: 100, width: 40, height: 20 },
			{ text: 'B', confidence: 90, left: 12, top: 109, width: 40, height: 20 }
		];
		expect(groupWordsIntoLines(words).map(line => line.text)).toEqual(['A', 'B']);
	});

	it('returns nothing for no words', () => {
		expect(groupWordsIntoLines([])).toEqual([]);
	});
});

describe('local slant', () => {
	// A curved receipt: level at the top, falling 0.08 px per px at the bottom.
	const curved = (): KeyedWord[] => Array.from({ length: 40 }, (_, row) => {
		const slope = row < 20 ? 0 : 0.08;
		const y = 100 + row * SPACING;
		return [20, 300, 620].map((left, index) => ({ text: index === 2 ? '1,00' : `W${row}${index}`, confidence: 90, left, top: Math.round(y + slope * (left + 28) - HEIGHT / 2), width: 56, height: HEIGHT, group: `1.1.${row}` }));
	}).flat();

	it('measures the slant around each height and falls back to the whole photo', () => {
		const field = slopeField(curved());
		expect(field(300)).toBeCloseTo(0, 3);
		expect(field(1500)).toBeCloseTo(0.08, 3);
		expect(slopeField(receiptWords(ROWS))(300)).toBeCloseTo(SLOPE, 2);
	});

	it('keeps every price on its own line from the level top to the slanted bottom', () => {
		const lines = groupWordsIntoLines(curved());
		expect(lines).toHaveLength(40);
		expect(lines.every((line, row) => line.text === `W${row}0 W${row}1 1,00`)).toBe(true);
	});
});
