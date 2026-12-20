import { describe, expect, it } from 'vitest';
import { findPrintedCount, normalizeLines, parseReceiptText, piecesOf, printedCountFits } from './index';
import { countDiffers, editableFromScan, saveGate, savePayload, type EditableReceipt, type ScanResponse } from './scanDraft';
import { reviewReason } from './batchImport';

const lines = (text: string) => normalizeLines(text);

describe('item count printed on the receipt', () => {
	it('reads lines and articles in the app languages', () => {
		expect(findPrintedCount(lines('Total 20 articles 77.65'))).toEqual({ kind: 'articles', value: 20 });
		expect(findPrintedCount(lines('Nombre de lignes:22'))).toEqual({ kind: 'lines', value: 22 });
		expect(findPrintedCount(lines('NOMBRE D\'ARTICLES : 7'))).toEqual({ kind: 'articles', value: 7 });
		expect(findPrintedCount(lines('Anzahl Artikel: 5'))).toEqual({ kind: 'articles', value: 5 });
		expect(findPrintedCount(lines('Anzahl Positionen 4'))).toEqual({ kind: 'lines', value: 4 });
		expect(findPrintedCount(lines('Liczba pozycji: 12'))).toEqual({ kind: 'lines', value: 12 });
		expect(findPrintedCount(lines('Number of items 3'))).toEqual({ kind: 'articles', value: 3 });
		expect(findPrintedCount(lines('MASLO 7,99 A\nSUMA PLN 7,99'))).toBeNull();
		// An amount is not a count, nor is a zero.
		expect(findPrintedCount(lines('Nombre de lignes: 2,50'))).toBeNull();
		expect(findPrintedCount(lines('Total 0 articles'))).toBeNull();
	});

	it('takes articles as pieces or lines, and lines only as lines', () => {
		const items = [{ quantity: 2, unit: null }, { quantity: 3, unit: null }, { quantity: 0.532, unit: 'kg' as const }];
		expect(piecesOf(items)).toBe(6);
		expect(printedCountFits({ kind: 'articles', value: 6 }, items)).toBe(true);
		expect(printedCountFits({ kind: 'articles', value: 3 }, items)).toBe(true);
		expect(printedCountFits({ kind: 'lines', value: 6 }, items)).toBe(false);
		expect(printedCountFits({ kind: 'lines', value: 3 }, items)).toBe(true);
	});

	it('warns when the items read miss lines, and the count line is no item', () => {
		const receipt = parseReceiptText('ARAVIE\nBoisson 6,76 A\nPoivre 3,18 A\nNombre de lignes:3\nTOTAL TTC:9,94€');
		expect(receipt.items.map(item => item.grossPrice)).toEqual([6.76, 3.18]);
		expect(receipt.printedCount).toEqual({ kind: 'lines', value: 3 });
		expect(receipt.warnings).toContainEqual({ code: 'item_count_mismatch', printed: 3, kind: 'lines', items: 2 });
	});

	it('does not warn when the pieces match "Total N articles"', () => {
		const receipt = parseReceiptText('E.LECLERC\nBURGER GEANT\n2 X 1.00€ 2.00\nHACHE 20.18\nTotal 3 articles 22.18');
		expect(receipt.items).toHaveLength(2);
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('item_count_mismatch');
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
	});
});

describe('save gate of the preview', () => {
	const draft = (items: Array<[string, number, number]>, total: number | null, printedCount: ScanResponse['draft']['printedCount']): ScanResponse => ({
		input: 'image',
		draft: {
			country: 'FR', language: 'fr', currency: 'EUR', storeName: 'ARAVIE', storeChain: null, purchasedAt: '2026-12-12T15:04', receiptNumber: null,
			total, itemsTotal: 0, deposit: 0, printedCount, warnings: [],
			items: items.map(([name, quantity, grossPrice]) => ({ name, quantity, unit: null, unitPrice: grossPrice / quantity, grossPrice, discount: 0, price: grossPrice, vatCode: null, confidence: 90, lines: [0], lowConfidence: false, barcode: null, match: null }))
		}
	});
	const now = new Date('2026-12-19T12:00:00');
	const editable = (response: ScanResponse): EditableReceipt => editableFromScan(response, [], 'EUR', now);

	it('lets a receipt that adds up through with one click', () => {
		expect(saveGate(editable(draft([['Boisson', 4, 6.76], ['Poivre', 2, 3.18]], 9.94, { kind: 'lines', value: 2 })))).toBeNull();
		expect(saveGate(editable(draft([['Boisson', 4, 6.76]], null, null)))).toBeNull();
	});

	it('reports the difference to the total and the missing lines', () => {
		const receipt = editable(draft([['Boisson', 4, 6.76], ['Poivre', 2, 3.18]], 116.32, { kind: 'lines', value: 22 }));
		expect(countDiffers(receipt)).toBe(true);
		expect(saveGate(receipt)).toEqual({ totalDifference: 106.38, printedCount: 22, read: 2 });
		// Adding the missing lines in the preview opens the gate again.
		receipt.printedCount = { kind: 'lines', value: 2 };
		receipt.total = 9.94;
		expect(saveGate(receipt)).toBeNull();
	});

	it('reports the pieces of all lines against an articles count, as the gate compares them', () => {
		// "Total 20 articles": 4 + 2 pieces on 2 lines are read; the message says 6, not 2.
		const receipt = editable(draft([['Boisson', 4, 6.76], ['Poivre', 2, 3.18]], 9.94, { kind: 'articles', value: 20 }));
		expect(saveGate(receipt)).toEqual({ totalDifference: null, printedCount: 20, read: 6 });
		receipt.printedCount = { kind: 'articles', value: 6 };
		expect(saveGate(receipt)).toBeNull();
	});

	it('keeps a multi-file import draft for review when the count differs', () => {
		const receipt = editable(draft([['Boisson', 4, 6.76], ['Poivre', 2, 3.18]], 9.94, { kind: 'lines', value: 3 }));
		expect(reviewReason(receipt)).toBe('count');
	});
});

describe('store layout sent with the save', () => {
	const response = (total: number): ScanResponse => ({
		draft: {
			country: 'FR', language: 'fr', currency: 'EUR', storeName: 'ARAVIE', storeChain: null, purchasedAt: '2026-12-12T15:04', receiptNumber: null, total, itemsTotal: 6.76, warnings: [],
			items: [{ name: 'Boisson', quantity: 4, unit: null, unitPrice: 1.69, grossPrice: 6.76, discount: 0, price: 6.76, vatCode: 'A', confidence: 90, lines: [0], lowConfidence: false, barcode: null, match: null }]
		},
		input: 'image',
		layout: { storeKey: 'ARAVIE', strategy: 'records', columnLeft: 0.7, columnRight: 0.9, fromTemplate: true }
	});

	it('goes with a receipt that adds up, without the template flag', () => {
		const receipt = editableFromScan(response(6.76), [], 'EUR');
		expect(savePayload(receipt, 'id')?.layout).toEqual({ storeKey: 'ARAVIE', strategy: 'records', columnLeft: 0.7, columnRight: 0.9 });
	});

	it('stays home when the lines do not add up to the total', () => {
		expect(savePayload(editableFromScan(response(9.99), [], 'EUR'), 'id')).not.toHaveProperty('layout');
	});
});
