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
	({ storeName: 'Carrefour Market', purchasedAt: '2026-12-19', currency: 'EUR', items, total: 7.4, itemCount: null, subtotalHT: null, receiptNumber: null, ...extra });

describe('reconcile an engine reading with the OCR', () => {
	it('collects the amounts printed on the photo', () => {
		expect([...ocrAmounts(OCR_LINES)].sort((a, b) => a - b)).toEqual([120, 310, 740]);
	});

	it('marks amounts confirmed by the photo or by the line arithmetic green, the rest yellow', () => {
		expect(readingComplete(ocr)).toBe(false);
		const draft = reconcileExtraction(extraction([entry('CAFE', 3.1), entry('THE', 2.2, { quantity: 2, unitPrice: 1.1 }), entry('SUCRE', 1.2), entry('SEL', 0.9)]), ocr, OCR_LINES);
		expect(draft.items.map(item => [item.name, item.price, item.lowConfidence, item.arithmetic])).toEqual([
			['CAFE', 3.1, false, null], ['THE', 2.2, false, 'ok'], ['SUCRE', 1.2, false, null], ['SEL', 0.9, false, null]
		]);
		// Rows of the photo come from the OCR item with the same amount.
		expect(draft.items[0].lines).toEqual(ocr.items.find(item => item.name === 'CAFE')!.lines);
		expect(draft.items[3].lines).toEqual([]);
		// SEL 0,90 is nowhere on the photo and has no quantity x price, but the reading closes
		// the printed total, which vouches for it: not marked apart.
		expect(draft.items.map(item => item.unconfirmed ?? false)).toEqual([false, false, false, false]);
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

	it('does not mark red the rows a weaker OCR pass missed when the engine reading closes the total and the count (Gemini, 17 lines, 20 pieces, 77,65 €)', () => {
		// Gemini gives no per-field confidence. Tesseract missed MAIS JEUNES GRAINS 1/2 (1,57) and AROME VANILLE (2,97).
		const seenRows: Array<[string, number, number?]> = [
			['LAIT DEMI ECREME', 1.05, 2], ['BEURRE DOUX', 2.89], ['YAOURT NATURE', 1.66, 2], ['PAIN DE MIE', 1.79], ['JAMBON BLANC', 3.45],
			['EMMENTAL RAPE', 2.35], ['OEUFS X12', 3.29], ['PATES PENNE', 0.99, 2], ['RIZ LONG', 1.89], ['TOMATES PELEES', 1.15],
			['HUILE OLIVE', 7.99], ['CAFE MOULU', 4.59], ['CHOCOLAT NOIR', 1.99], ['POULET ROTI', 8.9], ['LESSIVE', 25.43]
		];
		const missed: Array<[string, number]> = [['MAIS JEUNES GRAINS 1/2', 1.57], ['AROME VANILLE', 2.97]];
		const rows = [...seenRows.slice(0, 6), missed[0], ...seenRows.slice(6, 11), missed[1], ...seenRows.slice(11)];
		const items = rows.map(([name, price, quantity]) => quantity
			? entry(name, Math.round(price * quantity * 100) / 100, { quantity, unitPrice: price })
			: entry(name, price));
		const total = Math.round(items.reduce((sum, item) => sum + item.amount * 100, 0)) / 100;
		expect([items.length, total]).toEqual([17, 77.65]);
		const ocrLines = ['SUPER U', ...seenRows.map(([name, price, quantity]) => `${name} ${(Math.round(price * (quantity ?? 1) * 100) / 100).toFixed(2).replace('.', ',')}`), 'TOTAL 77,65'].map(line);
		const tesseract = parseReceiptText(ocrLines, { country: 'FR', ocr: true });
		expect(ocrAmounts(ocrLines).has(157) || ocrAmounts(ocrLines).has(297)).toBe(false);

		const read = (extra: Partial<ReceiptExtraction>) => reconcileExtraction(extraction(items, { total: 77.65, itemCount: 20, ...extra }), tesseract, ocrLines);
		const closed = read({});
		expect(closed.printedCount).toEqual({ kind: 'articles', value: 20 });
		expect(closed.items.filter(item => item.unconfirmed)).toEqual([]);
		expect(closed.items.filter(item => item.lowConfidence).map(item => item.name)).toEqual([]);

		// The total does not close: the rows nothing vouches for stay red.
		const open = reconcileExtraction(extraction(items, { total: 80.0, itemCount: 20 }), parseReceiptText([...ocrLines.slice(0, -1), line('TOTAL 80,00')], { country: 'FR', ocr: true }), [...ocrLines.slice(0, -1), line('TOTAL 80,00')]);
		expect(open.items.filter(item => item.unconfirmed).map(item => [item.name, item.unconfirmedReason])).toEqual([['MAIS JEUNES GRAINS 1/2', 'unseen'], ['AROME VANILLE', 'unseen']]);
		// The printed count does not close either: still red.
		expect(read({ itemCount: 21 }).items.filter(item => item.unconfirmed).map(item => item.name)).toEqual(['MAIS JEUNES GRAINS 1/2', 'AROME VANILLE']);
		// A quantity x price contradiction stays red even on a closed receipt.
		const wrong = items.map(item => item.name === 'BEURRE DOUX' ? { ...item, unitPrice: 2.5 } : item);
		expect(reconcileExtraction(extraction(wrong, { total: 77.65, itemCount: 20 }), tesseract, ocrLines).items.filter(item => item.unconfirmed).map(item => [item.name, item.unconfirmedReason])).toEqual([['BEURRE DOUX', 'arithmetic']]);
	});

	it('takes the engine receipt number when the OCR found none', () => {
		expect(ocr.receiptNumber).toBeNull();
		expect(reconcileExtraction(extraction([entry('CAFE', 3.1)], { receiptNumber: '0325' }), ocr, OCR_LINES).receiptNumber).toBe('0325');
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

	it('passes the department of the receipt to the items read by the engine', () => {
		const lines = ['E.LECLERC', '>> BOUCHERIE TRAD.', 'MERGUEZ TRAD 9,09', '>> EPICERIE', 'OREO 2,10', 'TOTAL 11,19'].map(line);
		const parsed = parseReceiptText(lines, { country: 'FR', ocr: true });
		const fromPhoto = reconcileExtraction(extraction([entry('MERGUEZ TRAD', 9.09), entry('OREO', 2.1)], { total: 11.19 }), parsed, lines);
		expect(fromPhoto.items.map(item => [item.name, item.section, item.sectionBroad ?? false])).toEqual([['MERGUEZ TRAD', 'fleisch', false], ['OREO', 'gewuerze', true]]);
		// The engine's own section text wins, and no heading is ever an item.
		const fromEngine = reconcileExtraction(extraction([entry('MERGUEZ TRAD', 9.09, { section: '>> LEGUMES' }), entry('OREO', 2.1)], { total: 11.19 }), parsed, lines);
		expect(fromEngine.items.map(item => item.section)).toEqual(['obst', 'gewuerze']);
		expect(fromEngine.items.some(item => /BOUCHERIE|EPICERIE/u.test(item.name))).toBe(false);
	});
});
