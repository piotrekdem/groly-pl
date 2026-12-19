import { describe, expect, it } from 'vitest';
import { normalizeLines, parseReceiptText } from './index';
import { chooseReading, itemStatus, readingScore, readings } from './strategies';
import { editableFromScan, emptyLine, lineStatus, type ScanResponse } from './scanDraft';

const RECORDS = `ARAVIE
Q DESIGNATION P.U. MONT. TVA
4X MOI60097 Boisson 1,69 6,76 A
Rafraichissante avec Jus
2X MOW62065 Boisson à 2,19 4,38 A
la Cerise 1L
1X MO92172 Nougatine à 1,45 1,45 A
base de graines
Nombre de lignes:3
TOTAL TTC:12,59€`;

describe('layout strategies', () => {
	it('lists the line reading first and every strategy that found a shape', () => {
		const found = readings(normalizeLines(RECORDS), 0, null);
		expect(found.map(reading => reading.strategy)).toEqual(['lines', 'records']);
		expect(found.every(reading => Number.isFinite(reading.score))).toBe(true);
	});

	it('keeps the line reading on a plain receipt', () => {
		const receipt = parseReceiptText('SKLEP\nMASLO 7,99\nCHLEB 4,50\nSUMA PLN 12,49');
		expect(receipt.strategy).toBe('lines');
	});

	it('picks records when both close but only records check their arithmetic', () => {
		const lines = normalizeLines(RECORDS);
		const chosen = chooseReading(lines, 0, null);
		expect(chosen.strategy).toBe('records');
		expect(parseReceiptText(RECORDS).strategy).toBe('records');
	});

	it('scores closing on the total above everything else', () => {
		const item = (price: number, extra = {}) => ({ name: 'X', quantity: 1, unit: null, unitPrice: price, grossPrice: price, discount: 0, price, vatCode: null, confidence: 90, lines: [0], lowConfidence: false, ...extra });
		const closing = { items: [item(2), item(3)], total: 5, deposit: 0, warnings: [] };
		const open = { items: [item(2), item(2.5), item(1, { arithmetic: 'ok' as const })], total: 5, deposit: 0, warnings: [] };
		expect(readingScore(closing, null)).toBeGreaterThan(readingScore(open, null));
		expect(readingScore({ ...closing, items: closing.items.map(entry => ({ ...entry, arithmetic: 'ok' as const })) }, null)).toBeGreaterThan(readingScore(closing, null));
		expect(readingScore(closing, { value: 2, kind: 'lines' })).toBe(readingScore(closing, null) + 20);
	});
});

describe('row status', () => {
	it('is red without an amount, yellow when uncertain or restored, green otherwise', () => {
		expect(itemStatus({ priceMissing: true, lowConfidence: true })).toBe('missing');
		expect(itemStatus({ lowConfidence: true })).toBe('check');
		expect(itemStatus({ lowConfidence: false, arithmetic: 'restored' })).toBe('check');
		expect(itemStatus({ lowConfidence: false, arithmetic: 'ok' })).toBe('ok');
		expect(itemStatus({ lowConfidence: false })).toBe('ok');
	});

	it('follows the preview line as the user fills in the amount', () => {
		const base = { name: 'X', quantity: 1, unit: null, unitPrice: null, discount: 0, vatCode: null, confidence: 90, lines: [0], barcode: null, match: null };
		const response: ScanResponse = { draft: {
			country: 'FR', language: 'fr', currency: 'EUR', storeName: 'S', storeChain: null, purchasedAt: '2026-12-01T10:00', receiptNumber: null, total: 10, itemsTotal: 0, warnings: [],
			items: [
				{ ...base, grossPrice: 0, price: 0, lowConfidence: false, priceMissing: true },
				{ ...base, grossPrice: 4, price: 4, lowConfidence: true },
				{ ...base, grossPrice: 6, price: 6, lowConfidence: false, arithmetic: 'ok' }
			]
		} };
		const lines = editableFromScan(response, [], 'EUR').lines;
		expect(lines.map(lineStatus)).toEqual(['missing', 'check', 'ok']);
		expect(lines.map(line => line.checked)).toEqual([false, false, true]);
		lines[0].grossPrice = '0,50';
		expect(lineStatus(lines[0])).toBe('ok');
		expect(lineStatus(emptyLine())).toBe('missing');
	});
});
