import { describe, expect, it } from 'vitest';
import { parseReceiptText } from '#lib/receipts/index';
import { ocrAmounts, preferEngine, readingComplete, reconcileExtraction } from './reconcile';
import type { ExtractedItem, ReceiptExtraction } from './schema';

const line = (text: string) => ({ text, confidence: 90 });
// The OCR missed the amount of THE and misread SEL: the receipt does not add up.
const OCR_LINES = ['CARREFOUR', '19/12/2026 17:15', 'CAFE 3,10', 'THE', 'SUCRE 1,20', 'SEL 0,8O', 'TOTAL A PAYER 7,40'].map(line);
const ocr = parseReceiptText(OCR_LINES, { country: 'FR', ocr: true });
const entry = (name: string, amount: number, extra: Partial<ExtractedItem> = {}): ExtractedItem =>
	({ name, amount, code: null, quantity: 1, unit: null, unitPrice: null, discount: 0, vat: null, confidence: null, ...extra });
const extraction = (items: ExtractedItem[], extra: Partial<ReceiptExtraction> = {}): ReceiptExtraction =>
	({ storeName: 'Carrefour Market', purchasedAt: '2026-12-19', currency: 'EUR', items, total: 7.4, itemCount: null, subtotalHT: null, ...extra });

describe('reconcile an engine reading with the OCR', () => {
	it('collects the amounts printed on the photo', () => {
		expect([...ocrAmounts(OCR_LINES)].sort((a, b) => a - b)).toEqual([120, 310, 740]);
	});

	it('marks amounts confirmed by the photo or by the line arithmetic green, the rest yellow', () => {
		expect(readingComplete(ocr)).toBe(false);
		const draft = reconcileExtraction(extraction([entry('CAFE', 3.1), entry('THE', 2.2, { quantity: 2, unitPrice: 1.1 }), entry('SUCRE', 1.2), entry('SEL', 0.9)]), ocr, OCR_LINES);
		expect(draft.items.map(item => [item.name, item.price, item.lowConfidence, item.arithmetic])).toEqual([
			['CAFE', 3.1, false, null], ['THE', 2.2, false, 'ok'], ['SUCRE', 1.2, false, null], ['SEL', 0.9, true, null]
		]);
		// Rows of the photo come from the OCR item with the same amount.
		expect(draft.items[0].lines).toEqual(ocr.items.find(item => item.name === 'CAFE')!.lines);
		expect(draft.items[3].lines).toEqual([]);
		// SEL 0,90 is nowhere on the photo and has no quantity x price: marked apart.
		expect(draft.items.map(item => item.unconfirmed ?? false)).toEqual([false, false, false, true]);
		expect(draft).toMatchObject({ total: 7.4, itemsTotal: 7.4, currency: 'EUR', purchasedAt: '2026-12-19T17:15', storeName: 'Carrefour' });
		expect(readingComplete(draft)).toBe(true);
		expect(preferEngine(ocr, draft)).toBe(true);
	});

	it('flags a line whose own arithmetic fails and a low engine confidence', () => {
		const draft = reconcileExtraction(extraction([entry('CAFE', 3.1, { quantity: 2, unitPrice: 1.2 }), entry('SUCRE', 1.2, { confidence: 40 })]), ocr, OCR_LINES);
		expect(draft.items.map(item => [item.arithmetic, item.lowConfidence])).toEqual([['failed', true], [null, true]]);
		expect(draft.warnings.map(warning => warning.code)).toContain('total_mismatch');
	});

	it('does not mark red an amount a weaker OCR pass missed when the engine is sure of it', () => {
		// Tesseract skipped two rows; Azure read them with high TotalPrice confidence.
		const lines = ['INTERMARCHE', 'CAFE 3,10', 'TOTAL 7,64'].map(line);
		const weak = parseReceiptText(lines, { country: 'FR', ocr: true });
		const draft = reconcileExtraction(extraction([
			entry('CAFE', 3.1, { confidence: 97 }),
			entry('MAIS JEUNES GRAINS 1/2', 1.57, { confidence: 95 }),
			entry('AROME VANILLE', 2.97, { confidence: 92 }),
			entry('SUCRE', 1.2, { confidence: 70 }),
			entry('SEL', 0.8, { confidence: 45 }),
			entry('THE', 2.5, { quantity: 2, unitPrice: 1.1, confidence: 99 }),
			entry('MIEL', 4.2, { quantity: 2, unitPrice: 2.1 })
		], { total: 7.64 }), weak, lines);
		const marks = draft.items.map(item => [item.name, item.lowConfidence, item.unconfirmedReason ?? null]);
		expect(marks).toEqual([
			['CAFE', false, null],
			['MAIS JEUNES GRAINS 1/2', false, null],
			['AROME VANILLE', false, null],
			// Medium confidence, not on the photo: to check (yellow), not red.
			['SUCRE', true, null],
			// Red only for a low confidence or a contradiction of quantity x price.
			['SEL', true, 'low_confidence'],
			['THE', true, 'arithmetic'],
			['MIEL', false, null]
		]);
		expect(draft.items.filter(item => item.unconfirmed).map(item => item.name)).toEqual(['SEL', 'THE']);
	});

	it('keeps the total the photo confirms over an invented one', () => {
		const draft = reconcileExtraction(extraction([entry('CAFE', 3.1)], { total: 9.99 }), ocr, OCR_LINES);
		expect(draft.total).toBe(7.4);
	});

	it('keeps a built-in reading that adds up over an engine reading that does not', () => {
		const goodLines = ['CARREFOUR', '19/12/2026 17:15', 'CAFE 1,00', 'SUCRE 2,00', 'TOTAL A PAYER 3,00'].map(line);
		const good = parseReceiptText(goodLines, { country: 'FR', ocr: true });
		expect(readingComplete(good)).toBe(true);
		const worse = reconcileExtraction(extraction([entry('CAFE', 1)], { total: 3 }), good, goodLines);
		expect(preferEngine(good, worse)).toBe(false);
	});
});
