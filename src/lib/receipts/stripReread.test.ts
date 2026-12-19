import { describe, expect, it } from 'vitest';
import { parseReceiptText, type ReceiptWord } from './index';
import { applyStripReread, mergeStripWords, needsStripReread, rereadIsBetter, stripAmountWord } from './stripReread';

const word = (text: string, left: number, top: number, confidence = 92): ReceiptWord => ({ text, confidence, left, top, width: text.length * 12, height: 24 });
const line = (...words: ReceiptWord[]) => ({ text: words.map(entry => entry.text).join(' '), confidence: Math.round(words.reduce((sum, entry) => sum + entry.confidence, 0) / words.length), words });
const COLUMN = { left: 580, right: 680, amounts: 3 };

describe('second pass over the price column', () => {
	it('fills unread amounts and keeps the ones the first pass read', () => {
		const lines = [line(word('CAFE', 40, 40), word('3,10', 600, 40)), line(word('THE', 40, 80), word('an', 600, 80, 20)), line(word('SUCRE', 40, 120))];
		const merged = mergeStripWords(lines, [word('8.10', 600, 41), word('2.20', 600, 82), word('1.20', 601, 119), word('NOM', 40, 40)], COLUMN);
		expect(merged.map(entry => entry.text)).toEqual(['CAFE 3,10', 'THE 2.20', 'SUCRE 1.20']);
		// Filled lines are flagged to be checked.
		expect(merged[1].confidence).toBeLessThan(60);
		expect(merged[0].confidence).toBe(92);
	});

	it("adds an amount at no line's height as a line of its own, in reading order", () => {
		const lines = [line(word('CAFE', 40, 40), word('3,10', 600, 40)), line(word('SEL', 40, 160), word('0,90', 600, 160))];
		expect(mergeStripWords(lines, [word('2.20', 600, 100)], COLUMN).map(entry => entry.text)).toEqual(['CAFE 3,10', '2.20', 'SEL 0,90']);
	});

	it('puts back a lost separator with a low confidence and ignores what is no amount', () => {
		expect(stripAmountWord(word('197', 600, 0))).toMatchObject({ text: '1.97', confidence: 50 });
		expect(stripAmountWord(word('2,30€', 600, 0))).toMatchObject({ text: '2,30', confidence: 92 });
		expect(stripAmountWord(word('.-', 600, 0))).toBeNull();
		expect(stripAmountWord(word('1234567', 600, 0))).toBeNull();
	});

	it('is asked for only when an amount is missing or the items do not add up', () => {
		expect(needsStripReread(parseReceiptText('SKLEP\nMASLO 7,99\nSUMA PLN 7,99'))).toBe(false);
		expect(needsStripReread(parseReceiptText('SKLEP\nMASLO 7,99\nSUMA PLN 9,99'))).toBe(true);
		expect(needsStripReread(parseReceiptText('SKLEP'))).toBe(false);
	});

	it('takes the second reading only when it closes or misses fewer prices', () => {
		const open = parseReceiptText('SKLEP\nMASLO 7,99\nCHLEB 1,50\nSUMA PLN 12,49');
		const closed = parseReceiptText('SKLEP\nMASLO 7,99\nCHLEB 4,50\nSUMA PLN 12,49');
		expect(rereadIsBetter(open, closed)).toBe(true);
		expect(rereadIsBetter(closed, open)).toBe(false);
		expect(rereadIsBetter(open, open)).toBe(false);
		// The digits-only pass never moves the total ("TOTAL HT" read for "TOTAL TTC").
		expect(rereadIsBetter(open, { ...closed, total: 9.49 })).toBe(false);
	});

	it('returns the first lines and draft when the second pass reads worse', () => {
		const lines = [line(word('MASLO', 40, 40), word('7,99', 600, 40)), line(word('CHLEB', 40, 80), word('4,50', 600, 80)), line(word('SUMA', 40, 120), word('12,49', 600, 120))];
		const parse = (input: typeof lines) => parseReceiptText(input, { ocr: true });
		const draft = parse(lines);
		const result = applyStripReread(lines, draft, COLUMN, [word('1.00', 600, 200)], parse);
		expect(result.improved).toBe(false);
		expect(result.draft).toBe(draft);
		expect(result.lines).toBe(lines);
	});
});
