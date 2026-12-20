// The built-in test receipt: a synthetic photo (static/receipt-engine-test.jpg, no
// personal data) whose content is known, so "Test" shows real reading quality: the
// time taken, the items read and whether the total matched.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { roundMoney } from '#lib/shoppingMoney';
import type { ReceiptExtraction } from './schema';
import type { EngineHints, EngineImage } from './types';

export const TEST_RECEIPT = {
	file: 'receipt-engine-test.jpg',
	items: [['APPLES', 2.4], ['BREAD', 1.85], ['MILK', 1.98], ['COFFEE', 4.75]] as Array<[string, number]>,
	total: 10.98,
	hints: { country: null, language: 'en', currency: 'EUR' } satisfies EngineHints
};

let cached: EngineImage | null = null;

/** The test photo, from the build output in production and from static/ in development. */
export function testReceiptImage(root = process.cwd()): EngineImage {
	if (cached) return cached;
	for (const folder of ['build/client', 'static']) {
		const file = path.join(root, folder, TEST_RECEIPT.file);
		if (existsSync(file)) {
			cached = { bytes: new Uint8Array(readFileSync(file)), mime: 'image/jpeg' };
			return cached;
		}
	}
	throw new Error('test receipt image missing');
}

export type TestScore = { items: number; expectedItems: number; itemsMatched: number; total: number | null; totalMatches: boolean };

/** How well an engine read the test receipt. */
export function scoreTestReading(reading: ReceiptExtraction): TestScore {
	const amounts = reading.items.map(item => roundMoney(item.amount - item.discount));
	const matched = TEST_RECEIPT.items.filter(([name, amount]) =>
		reading.items.some((item, index) => item.name.toUpperCase().includes(name) && Math.abs(amounts[index] - amount) < 0.005)).length;
	return {
		items: reading.items.length,
		expectedItems: TEST_RECEIPT.items.length,
		itemsMatched: matched,
		total: reading.total,
		totalMatches: reading.total !== null && Math.abs(reading.total - TEST_RECEIPT.total) < 0.005
	};
}
