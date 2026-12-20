import { describe, expect, it } from 'vitest';
import { validateReceiptBody } from '#lib/server/shoppingReceipts';
import { parseReceiptText } from './index';
import {
	categoryQuestion, editableCount, editableFromScan, editableTotal, lineEdited, lineGross, linePaid, lineProblems, lineStatus, newClientRequestId, saveGate, savePayload,
	type ScanResponse
} from './scanDraft';

const scanOf = (text: string): ScanResponse => {
	const draft = parseReceiptText(text, { country: 'FR' });
	return { draft: { ...draft, items: draft.items.map(item => ({ ...item, barcode: null, match: null })) }, input: 'image' };
};
const LECLERC = ['E.LECLERC', 'PZ CONC TOM FR 140 PAV20', '3 X 1.42€   4.26', 'PAIN 1.20', 'Total 4 articles 5.46'].join('\n');

describe('editing a line of the scan preview', () => {
	it('reads "3 X 1.42€ 4.26" as quantity 3, unit price 1,42 and a line of 4,26', () => {
		const receipt = editableFromScan(scanOf(LECLERC), [], 'EUR');
		const tomato = receipt.lines[0];
		expect([tomato.name, tomato.quantity, tomato.unitPrice]).toEqual(['PZ CONC TOM FR 140 PAV20', '3', '1,42']);
		expect(lineGross(tomato)).toBe(4.26);
		expect(linePaid(tomato)).toBe(4.26);
		expect(editableTotal(receipt)).toBe(5.46);
		expect(editableCount(receipt)).toEqual({ lines: 2, pieces: 4 });
		expect(saveGate(receipt)).toBeNull();
		expect(savePayload(receipt, 'id')!.items[0]).toMatchObject({ quantity: 3, price: 4.26, discount: 0 });
	});

	it('recomputes the line, the total, the count and the gate after a manual fix', () => {
		// OCR read the multiplier line badly: one piece at 1,24, the receipt does not close.
		const misread = LECLERC.replace('3 X 1.42€   4.26', '1.24');
		const receipt = editableFromScan(scanOf(misread), [], 'EUR');
		const tomato = receipt.lines[0];
		tomato.lowConfidence = true;
		expect(lineStatus(tomato)).toBe('check');
		expect(editableTotal(receipt)).toBe(2.44);
		expect(saveGate(receipt)).toEqual({ totalDifference: 3.02, printedCount: 4, read: 2 });

		tomato.quantity = '3';
		expect(lineGross(tomato)).toBe(3.72);
		expect(saveGate(receipt)).toMatchObject({ totalDifference: 0.54, printedCount: null });
		tomato.unitPrice = '1,42';
		expect(lineGross(tomato)).toBe(4.26);
		expect(linePaid(tomato)).toBe(4.26);
		expect(editableTotal(receipt)).toBe(5.46);
		expect(editableCount(receipt)).toEqual({ lines: 2, pieces: 4 });
		// Corrected by hand: no OCR warning left and the receipt saves without the second confirmation.
		expect(lineEdited(tomato)).toBe(true);
		expect(lineStatus(tomato)).toBe('ok');
		expect(saveGate(receipt)).toBeNull();

		const body = savePayload(receipt, newClientRequestId())!;
		expect(body.items[0]).toMatchObject({ name: 'PZ CONC TOM FR 140 PAV20', quantity: 3, price: 4.26, discount: 0 });
		const saved = validateReceiptBody(body, body.purchasedAt + 1000);
		expect(saved.ok).toBe(true);
		if (saved.ok) expect(saved.value.lines.map(line => line.price)).toEqual([4.26, 1.2]);
	});

	it('takes the discount off the whole line and checks it against the line amount', () => {
		const receipt = editableFromScan(scanOf(LECLERC), [], 'EUR');
		const tomato = receipt.lines[0];
		tomato.discount = '0,26';
		expect(linePaid(tomato)).toBe(4);
		expect(editableTotal(receipt)).toBe(5.2);
		expect(saveGate(receipt)).toMatchObject({ totalDifference: 0.26 });
		tomato.discount = '4,30';
		expect(lineProblems(tomato)).toEqual(['discount']);
		expect(linePaid(tomato)).toBeNull();
	});

	it('keeps the printed amount while quantity and unit price are as read', () => {
		// 0,452 kg for 1,80: the unit price shown is rounded, the amount stays exact.
		const receipt = editableFromScan(scanOf('SHOP\nTOMATES\n0,452 kg x 3,98 EUR/kg 1,80\nTOTAL 1,80'), [], 'EUR');
		const line = receipt.lines[0];
		expect(line.quantity).toBe('0,452');
		expect(lineGross(line)).toBe(1.8);
		line.quantity = '0,5';
		expect(lineGross(line)).toBe(1.99);
		line.quantity = '0,452';
		expect(lineGross(line)).toBe(1.8);
	});
});

describe('category of the receipt department on the preview', () => {
	const sectioned = (): ScanResponse => {
		const draft = parseReceiptText(['E.LECLERC', '>> BOUCHERIE TRAD.', 'MERGUEZ TRAD 9.09', '>> EPICERIE', 'OREO 2.10', 'Total 2 articles 11.19'].join('\n'), { country: 'FR' });
		return { draft: { ...draft, items: draft.items.map(item => ({ ...item, barcode: null, match: null })) }, input: 'image' };
	};

	it('asks only when an existing product has another category and the department is specific', () => {
		const receipt = editableFromScan(sectioned(), [], 'EUR');
		const [merguez, oreo] = receipt.lines;
		expect([merguez.section, oreo.section, oreo.sectionBroad]).toEqual(['fleisch', 'gewuerze', true]);
		// A new product takes the department without a question.
		expect(categoryQuestion(merguez, null)).toBeNull();
		const existing = { ...merguez, productId: 'p1' };
		expect(categoryQuestion(existing, 'snacks')).toEqual({ current: 'snacks', proposed: 'fleisch' });
		expect(categoryQuestion(existing, 'fleisch')).toBeNull();
		expect(categoryQuestion(existing, null)).toBeNull();
		// A broad department (>> EPICERIE) never questions a more specific category.
		expect(categoryQuestion({ ...oreo, productId: 'p2' }, 'snacks')).toBeNull();
	});

	it('sends the department, and the answer of the question, with the save', () => {
		const receipt = editableFromScan(sectioned(), [], 'EUR');
		expect(savePayload(receipt, 'id')!.items.map(item => [item.section, item.sectionBroad, item.useSection])).toEqual([
			['fleisch', undefined, undefined], ['gewuerze', true, undefined]
		]);
		receipt.lines[0] = { ...receipt.lines[0], productId: 'p1', categoryChoice: 'receipt' };
		receipt.lines[1] = { ...receipt.lines[1], productId: 'p2', categoryChoice: 'keep' };
		const [use, keep] = savePayload(receipt, 'id')!.items;
		expect(use).toMatchObject({ section: 'fleisch', useSection: true });
		expect(keep.section).toBeUndefined();
		expect(validateReceiptBody(savePayload(receipt, newClientRequestId()))).toMatchObject({ ok: true });
	});
});
