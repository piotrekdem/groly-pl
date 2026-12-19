// E.Leclerc e-receipt (PDF, two pages) as pdftotext -layout prints it. The PDF
// and this text are synthetic: made-up shop address, no card, tax or phone data.
// fixtures/leclerc-e-ticket.pdf is the file; fixtures/leclerc-e-ticket.txt its
// text layer (pdfText.real.test.ts checks that both still agree).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseReceiptText } from './index';
import { pdfTextLines } from '#lib/server/pdfText';

const TEXT = readFileSync(new URL('fixtures/leclerc-e-ticket.txt', import.meta.url), 'utf8');
const lines = () => pdfTextLines(TEXT).map(text => ({ text, confidence: 100 }));

describe('PDF e-receipt, E.Leclerc layout', () => {
	it('keeps both pages: the form feed separates them, no line is lost', () => {
		expect(TEXT.split('\f').filter(page => page.trim()).length).toBe(2);
		const all = pdfTextLines(TEXT);
		expect(all).toContain('>> EPICERIE');
		expect(all).toContain('>> DROGUERIE');
		expect(all.some(line => line.startsWith('BANANES'))).toBe(true);
	});

	it('reads items across the >> sections, multi-line quantities and weights', () => {
		const draft = parseReceiptText(lines());
		expect(draft).toMatchObject({ storeName: 'E.Leclerc', storeChain: 'E.Leclerc', country: 'FR', language: 'fr', currency: 'EUR', purchasedAt: '2026-12-18T17:42', receiptNumber: '4521' });
		expect(draft.items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.grossPrice])).toEqual([
			['CAFE MOULU PUR ARABICA 250G', 1, null, 3.49, 3.49],
			['BISCUITS SABLES NATURE', 1, null, 2.1, 2.1],
			['PATES COQUILLETTES 500G', 2, null, 1.35, 2.7],
			['YAOURT NATURE X8', 1, null, 2.3, 2.3],
			['BEURRE DOUX 250G', 1, null, 2.49, 2.49],
			['LAIT DEMI ECREME 1L', 3, null, 1.15, 3.45],
			['POMMES GOLDEN', 1.25, 'kg', 2.49, 3.11],
			['BANANES', 1, null, 1.89, 1.89],
			['LESSIVE LIQUIDE 2L', 1, null, 7.95, 7.95]
		]);
		// Section headers are not products.
		expect(draft.items.some(item => item.name.includes('>>') || /EPICERIE|FRAIS|DROGUERIE/u.test(item.name))).toBe(false);
	});

	it('applies BONS DE REDUCTION to the named items and pays "Reste à payer", not "Total N articles"', () => {
		const draft = parseReceiptText(lines());
		const byName = new Map(draft.items.map(item => [item.name, item]));
		expect(byName.get('CAFE MOULU PUR ARABICA 250G')).toMatchObject({ discount: 0.5, price: 2.99 });
		expect(byName.get('LESSIVE LIQUIDE 2L')).toMatchObject({ discount: 1.5, price: 6.45 });
		expect(draft.items.filter(item => item.discount > 0)).toHaveLength(2);
		// "Total Bon immediat -2,00" is the sum of the coupons, not a third discount.
		expect(draft.items.reduce((sum, item) => sum + item.discount, 0)).toBeCloseTo(2, 2);
		expect(draft.total).toBe(27.48);
		expect(draft.itemsTotal).toBe(27.48);
		expect(draft.warnings).toEqual([]);
		expect(draft.items.every(item => !item.lowConfidence)).toBe(true);
	});

	it('holds no personal data', () => {
		expect(TEXT).not.toMatch(/\b\d{4}[ *X]{1,3}\d{4}\b|\bSIRET\b|\bTVA\s*FR|\b0\d(?:[ .]?\d{2}){4}\b/u);
	});
});
