// Packet 4.1: more e-receipt layouts read from the PDF text layer (pdftotext -layout),
// with discounts, deposits, loyalty credits and receipt numbers. The fixtures are
// synthetic: made-up shops and addresses, no card numbers, tax ids, phones or people.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseReceiptText } from './index';
import { pdfTextLines } from '#lib/server/pdfText';

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const read = (name: string) => parseReceiptText(pdfTextLines(fixture(name)).map(text => ({ text, confidence: 100 })));
const rows = (receipt: ReturnType<typeof parseReceiptText>) =>
	receipt.items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.grossPrice, item.discount, item.price]);

describe('E.Leclerc e-receipt with columns (Qté, P.U., Montant, TVA)', () => {
	const receipt = read('leclerc-e-ticket-columns.txt');

	it('reads store, date, receipt number and total', () => {
		expect(receipt).toMatchObject({ storeChain: 'E.Leclerc', country: 'FR', language: 'fr', currency: 'EUR', purchasedAt: '2026-12-03T10:15', receiptNumber: '000123', total: 12.92 });
	});

	it('splits the quantity and unit price columns off the names', () => {
		expect(rows(receipt)).toEqual([
			['EAU MINERALE 6X1,5L', 1, null, 2.34, 2.34, 0, 2.34],
			["JUS D'ORANGE 1L", 2, null, 1.89, 3.78, 0.95, 2.83],
			['JAMBON BLANC X4', 1, null, 3.15, 3.15, 0, 3.15],
			['TOMATES GRAPPE', 0.846, 'kg', 3.49, 2.95, 0, 2.95],
			['LIQUIDE VAISSELLE 750ML', 1, null, 1.65, 1.65, 0, 1.65]
		]);
		expect(receipt.items.map(item => item.vatCode)).toEqual(['1', '1', '1', '1', '2']);
	});

	it('keeps the loyalty credit out of prices and the header out of the items', () => {
		expect(receipt.items.some(item => /TICKET|DESIGNATION|D.SIGNATION/iu.test(item.name))).toBe(false);
		expect(receipt.itemsTotal).toBe(12.92);
		expect(receipt.deposit).toBe(0);
		expect(receipt.warnings).toEqual([]);
	});
});

describe('Intermarché e-receipt', () => {
	const receipt = read('intermarche-e-ticket.txt');

	it('reads store, date, receipt number and total', () => {
		expect(receipt).toMatchObject({ storeChain: 'Intermarché', country: 'FR', currency: 'EUR', purchasedAt: '2026-12-05T18:07', receiptNumber: '0325', total: 12.69 });
	});

	it('applies loyalty and "2EME A" discounts to their items', () => {
		expect(rows(receipt)).toEqual([
			['LAIT DEMI ECREME UHT 1L', 2, null, 0.99, 1.98, 0, 1.98],
			['PAIN DE MIE COMPLET', 1, null, 1.79, 1.79, 0.3, 1.49],
			['RILLETTES DU MANS 220G', 2, null, 2.65, 5.3, 1.59, 3.71],
			['BIERE BLONDE 6X25CL', 1, null, 4.2, 4.2, 0, 4.2],
			['CAROTTES VRAC', 0.742, 'kg', 1.49, 1.11, 0, 1.11]
		]);
	});

	it('keeps the deposit and its return apart from the products', () => {
		expect(receipt.items.some(item => /CONSIGNE/u.test(item.name))).toBe(false);
		expect(receipt.deposit).toBe(0.2);
		expect(receipt.itemsTotal).toBe(12.49);
		expect(receipt.warnings).toEqual([]);
	});
});

describe('deposits on Polish and German receipts', () => {
	it('reads kaucja under the items and after the fiscal SUMA', () => {
		const underItems = parseReceiptText([
			'Biedronka', '2026-12-18 19:22', 'PARAGON FISKALNY', 'WODA MINERALNA 1,5L 2 x2,19 4,38C', 'KAUCJA BUTELKA PET 2 x0,50 1,00',
			'MLEKO 2% 1L 1 x3,49 3,49C', 'ZWROT KAUCJI -1,50', 'SUMA PLN 7,37'
		].join('\n'));
		expect(underItems.items.map(item => item.name)).toEqual(['WODA MINERALNA 1,5L', 'MLEKO 2% 1L']);
		expect(underItems).toMatchObject({ itemsTotal: 7.87, deposit: -0.5, total: 7.37, warnings: [] });

		const afterSum = parseReceiptText([
			'Biedronka', '2026-12-18 19:22', 'PARAGON FISKALNY', 'WODA MINERALNA 1,5L 2 x2,19 4,38C', 'SUMA PLN 4,38',
			'Opakowania zwrotne', 'Kaucja za opakowania 1,00', 'DO ZAPLATY 5,38'
		].join('\n'));
		expect(afterSum).toMatchObject({ itemsTotal: 4.38, deposit: 1, total: 5.38, warnings: [] });
	});

	it('reads Pfand and Leergut without turning them into products or discounts', () => {
		const receipt = parseReceiptText(['REWE Markt', '18.12.2026 19:22', 'MINERALWASSER 1,5L 0,49 A', 'PFAND 0,25 A', 'APFELSAFT 1L 1,29 A', 'LEERGUT -0,75', 'SUMME EUR 1,28'].join('\n'));
		expect(rows(receipt)).toEqual([
			['MINERALWASSER 1,5L', 1, null, 0.49, 0.49, 0, 0.49],
			['APFELSAFT 1L', 1, null, 1.29, 1.29, 0, 1.29]
		]);
		expect(receipt).toMatchObject({ deposit: -0.5, total: 1.28, warnings: [] });
	});

	it('still flags a real difference from the total', () => {
		const receipt = parseReceiptText(['REWE Markt', '18.12.2026 19:22', 'MILCH 1L 1,19 B', 'PFAND 0,25 A', 'SUMME EUR 2,44'].join('\n'));
		expect(receipt.warnings).toEqual([{ code: 'total_mismatch', total: 2.44, itemsTotal: 1.19, difference: 1 }]);
	});
});

describe('column layout safety', () => {
	it('takes columns only when quantity × price gives the amount', () => {
		const receipt = parseReceiptText(['E.Leclerc', '18/12/2026 19:22', 'PILES AA 4 2,99 3,49 1', 'TOTAL A PAYER 3,49'].join('\n'));
		expect(rows(receipt)).toEqual([['PILES AA 4 2,99', 1, null, 3.49, 3.49, 0, 3.49]]);
	});

	it('the fixtures hold no personal data', () => {
		for (const name of ['leclerc-e-ticket-columns.txt', 'intermarche-e-ticket.txt']) {
			expect(fixture(name)).not.toMatch(/\b\d{4}[ *X]{1,3}\d{4}\b|\bSIRET\b|\bSIREN\b|\bTVA\s*FR|\b0\d(?:[ .]?\d{2}){4}\b|@|https?:/u);
		}
	});
});
