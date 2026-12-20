import { describe, expect, it } from 'vitest';
import { parseReceiptText } from '#lib/receipts/index';
import { compareReadings, readingQuality } from './reconcile';

const receipt = (items: Array<[string, string]>, total: string, count: string | null = null) =>
	parseReceiptText(['E.LECLERC', ...items.map(([name, amount]) => `${name} ${amount}`), ...(count ? [`Total ${count} articles ${total}`] : [`TOTAL ${total}`])].join('\n'), { country: 'FR' });
const names = ['PAIN', 'LAIT', 'BEURRE', 'OEUFS', 'POMMES', 'BANANES', 'CAFE', 'THE', 'SUCRE', 'FARINE', 'RIZ', 'PATES', 'SEL', 'POIVRE', 'HUILE', 'VINAIGRE', 'MIEL'];

describe('which reading the preview shows', () => {
	// The built-in reading: 17 items, 5,73 € short of the printed 74,37 €.
	const ocrItems = names.map((name, index): [string, string] => [name, (index < 16 ? 4 : 4.64).toFixed(2)]);
	const ocr = receipt(ocrItems, '74.37', '17');

	it('measures both readings', () => {
		expect(readingQuality(ocr)).toEqual({ closes: false, items: 17, difference: 5.73, countGap: 0 });
	});

	it('never lets a 1-item reading with a bigger difference replace 17 items', () => {
		const engine = receipt([['PAIN', '5.81']], '74.37', '17');
		const verdict = compareReadings(ocr, engine);
		expect(verdict.engine).toMatchObject({ items: 1, difference: 68.56, closes: false });
		expect(verdict.better).toBe(false);
		// Even with a smaller difference, clearly fewer items do not replace the built-in draft.
		expect(compareReadings(ocr, receipt([['PAIN', '72.00']], '74.37')).better).toBe(false);
	});

	it('takes a reading that adds up, a smaller difference, then a closer count', () => {
		const closing = receipt([...ocrItems.slice(0, 16), ['MIEL', '10.37']], '74.37', '17');
		expect(compareReadings(ocr, closing)).toMatchObject({ better: true, engine: { closes: true, difference: 0 } });
		expect(compareReadings(closing, ocr).better).toBe(false);
		const nearer = receipt([...ocrItems.slice(0, 16), ['MIEL', '9.00']], '74.37', '17');
		expect(compareReadings(ocr, nearer).better).toBe(true);
		// Same difference (5,73 €), but 16 items for the 17 printed: the built-in draft stays.
		const fartherCount = receipt([...ocrItems.slice(0, 15), ['MIEL', '8.64']], '74.37', '17');
		expect(compareReadings(ocr, fartherCount)).toMatchObject({ better: false, engine: { difference: 5.73, countGap: 1 } });
	});
});
