import { describe, expect, it } from 'vitest';
import { findPurchaseDate, fixDateDigits, fixWeightTypos, normalizeLines, parseReceiptText } from './index';
import { findReceiptNumber } from './detect';

const lines = (text: string) => normalizeLines(text);

describe('receipt header: ticket number, date and time', () => {
	it('reads the number and the date from one "Ticket" header line', () => {
		const header = lines('INTERMARCHE\nTicket 0325 Caisse 002 le 05/12/2026 à 18h07');
		expect(findReceiptNumber(header)).toBe('0325');
		expect(findPurchaseDate(header)).toBe('2026-12-05T18:07');
		expect(findReceiptNumber(lines('TICKET N° 4521 - 18/12/26 17:42'))).toBe('4521');
		expect(findReceiptNumber(lines('Ticket: 05/12/2026'))).toBeNull();
	});

	it('reads the Intermarché footer "C002 06025 T0325"', () => {
		expect(findReceiptNumber(lines('01234 C002 06025 T0325'))).toBe('0325');
	});

	it('skips offer and best-before dates and prefers the dated header', () => {
		const text = lines('Offre valable jusqu\'au 31/12/2026\nINTERMARCHE\n05/12/2026\nTicket 0325 Caisse 002 05/12/2026 18:07');
		expect(findPurchaseDate(text)).toBe('2026-12-05T18:07');
		expect(findPurchaseDate(lines('MHD 01.01.2027\nBeleg-Nr. 4711 18.12.2026 19:05'))).toBe('2026-12-18T19:05');
		expect(findPurchaseDate(lines('20/12/2026\nCaisse 2'))).toBe('2026-12-20');
	});

	it('repairs O, l and I read instead of digits in a date or time', () => {
		expect(fixDateDigits('Ticket 0325 O5/l2/2026 18:O7')).toBe('Ticket 0325 05/12/2026 18:07');
		expect(fixDateDigits('BOLO 12/IO')).toBe('BOLO 12/IO');
		expect(findPurchaseDate(lines('Caisse 002 O5/12/2O26 l8:07'))).toBe('2026-12-05T18:07');
	});
});

describe('weight typos at the end of a name', () => {
	it('turns "q" and a final "6" read for "G" back into grams', () => {
		expect(fixWeightTypos('MAYONNAISE 330q')).toBe('MAYONNAISE 330G');
		expect(fixWeightTypos('CHIPS NATURE 2466')).toBe('CHIPS NATURE 246G');
		expect(fixWeightTypos('CHIPS 1506 NATURE')).toBe('CHIPS 150G NATURE');
	});

	it('leaves years, mixed-case names, numbers before a unit and leading codes alone', () => {
		expect(fixWeightTypos('BORDEAUX ROUGE 2016')).toBe('BORDEAUX ROUGE 2016');
		expect(fixWeightTypos('Chipsy solone 2466')).toBe('Chipsy solone 2466');
		expect(fixWeightTypos('PEPSI 1506 ML')).toBe('PEPSI 1506 ML');
		expect(fixWeightTypos('2466 CHIPS NATURE')).toBe('2466 CHIPS NATURE');
		expect(fixWeightTypos('CHIPS NATURE 246')).toBe('CHIPS NATURE 246');
	});
});

// OCR of a creased Intermarché-style receipt after the word boxes were regrouped.
const CREASED = [
	'Offre valable jusqu\'au 31/12/2026',
	'INTERMARCHE',
	'Ticket 0325 Caisse 002 le O5/12/2026 à 18h07',
	'LAIT DEMI ECREME UHT',
	'2 X 0,99            1,98',
	'CHIPS NATURE 2466   1,79',
	'MAYONNAISE 330q     2,15',
	'3 X 1,10            3,30',
	'EAU MINERALE 1,5L   3,30',
	'TOTAL               9,22',
	'CB                  9,22'
].join('\n');

describe('a creased receipt read from a photo', () => {
	it('keeps multipliers on their items, above or below, and reads the header', () => {
		const receipt = parseReceiptText(CREASED, { ocr: true });
		expect(receipt).toMatchObject({ receiptNumber: '0325', purchasedAt: '2026-12-05T18:07', total: 9.22, itemsTotal: 9.22, warnings: [] });
		expect(receipt.items.map(item => [item.name, item.quantity, item.unitPrice, item.price])).toEqual([
			['LAIT DEMI ECREME UHT', 2, 0.99, 1.98],
			['CHIPS NATURE 246G', 1, 1.79, 1.79],
			['MAYONNAISE 330G', 1, 2.15, 2.15],
			['EAU MINERALE 1,5L', 3, 1.1, 3.3]
		]);
	});

	it('keeps the exact text of e-receipts as printed', () => {
		const receipt = parseReceiptText(CREASED);
		expect(receipt.items.map(item => item.name)).toContain('CHIPS NATURE 2466');
	});

	it('uses a multiplier above a line only when it gives that line\'s amount', () => {
		const receipt = parseReceiptText('Ticket 7 05/12/2026 18:07\nPAIN 1,20\n3 X 1,10\nEAU MINERALE 1,5L 2,40\nTOTAL 3,60', { ocr: true });
		expect(receipt.items.map(item => [item.name, item.quantity, item.price])).toEqual([['PAIN', 1, 1.2], ['EAU MINERALE 1,5L', 1, 2.4]]);
	});
});
