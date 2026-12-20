import { describe, expect, it } from 'vitest';
import { editableFromScan, lineStatus, type ScanResponse } from './scanDraft';

const item = (name: string, grossPrice: number, extra: Record<string, unknown> = {}) => ({
	name, quantity: 1, unit: null, unitPrice: null, grossPrice, discount: 0, price: grossPrice, vatCode: null, confidence: null, lines: [],
	lowConfidence: false, barcode: null, match: null, ...extra
});
const response = (items: ReturnType<typeof item>[]): ScanResponse => ({
	draft: { country: 'FR', language: 'fr', currency: 'EUR', storeName: 'X', storeChain: null, purchasedAt: '2026-12-19', receiptNumber: null, items, total: 3, itemsTotal: 3, warnings: [] },
	input: 'image'
} as unknown as ScanResponse);

describe('amounts no source confirmed', () => {
	it('stand apart in the preview until the amount is edited', () => {
		const receipt = editableFromScan(response([item('A', 1), item('B', 2, { unconfirmed: true, lowConfidence: true })]), [], 'EUR');
		expect(receipt.lines.map(lineStatus)).toEqual(['ok', 'unconfirmed']);
		receipt.lines[1].grossPrice = '2,10';
		expect(lineStatus(receipt.lines[1])).toBe('check');
		receipt.lines[1].grossPrice = '';
		expect(lineStatus(receipt.lines[1])).toBe('missing');
	});
});
