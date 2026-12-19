import { describe, expect, it } from 'vitest';
import { normalizeLines, parseReceiptText, trailingAmount, type ReceiptTextLine, type ReceiptWord } from './index';
import { alignNamesToSlots, findPriceColumn, isTableHeader, parseByPriceColumn, wordAmount } from './priceColumn';
import { editableFromScan } from './scanDraft';

/**
 * Lines with word boxes: each entry is [name text at x=40, column text at x=600]
 * (either may be empty), one line every 40 px, as Tesseract would give them.
 */
function photo(rows: Array<[string, string]>): ReceiptTextLine[] {
	return rows.map(([name, column], index) => {
		const words: ReceiptWord[] = [];
		let x = 40;
		for (const text of name.split(' ').filter(Boolean)) {
			words.push({ text, confidence: 90, left: x, top: index * 40, width: text.length * 14, height: 24 });
			x += text.length * 14 + 12;
		}
		if (column) words.push({ text: column, confidence: 90, left: 600, top: index * 40, width: 70, height: 24 });
		return { text: words.map(word => word.text).join(' '), confidence: 90, height: 24, words };
	});
}

describe('price column', () => {
	it('finds the rightmost column of amounts', () => {
		const lines = photo([['HACHE', '9.09'], ['TOMATE', '2.15'], ['POIVRON', '2.99'], ['Total', '14.23']]);
		const column = findPriceColumn(lines);
		expect(column).not.toBeNull();
		expect(column!.left).toBeLessThan(600);
		expect(column!.right).toBeGreaterThan(670);
		expect(findPriceColumn(normalizeLines('HACHE 9.09\nTOMATE 2.15\nPOIVRON 2.99'))).toBeNull();
	});

	it('reads amounts with a VAT letter or a euro sign as one word', () => {
		expect(wordAmount('9.09')).toBe(9.09);
		expect(wordAmount('6,76A')).toBe(6.76);
		expect(wordAmount('1,00€')).toBe(1);
		expect(wordAmount('LE')).toBeNull();
	});

	it('gives every name the amount printed a line lower on a curved photo', () => {
		// E.Leclerc: the amounts sit one line below their names, a department
		// header carries the amount of HACHE.
		const lines = photo([
			['E.LECLERC', ''], ['>> BOUCHERIE TRAD.', ''], ['MERGUEZ TRAD', ''], ['HACHE', '9.09'], ['>> EPICERIE', '20.18'],
			['TOMATE GRAPPE', '2.15'], ['POIVRON TRICOLORE', '2.99'], ['Total 4 articles', '34.41']
		]);
		const receipt = parseReceiptText(lines, { ocr: true });
		expect(receipt.items.map(item => [item.name, item.grossPrice])).toEqual([['MERGUEZ TRAD', 9.09], ['HACHE', 20.18], ['TOMATE GRAPPE', 2.15], ['POIVRON TRICOLORE', 2.99]]);
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
	});

	it('keeps an item whose amount could not be read, and fills it from the total when it is the only one', () => {
		const rows: Array<[string, string]> = [['SHOP', ''], ['HACHE', '9.09'], ['MAIS JEUNES GRAINS', 'LE'], ['TOMATE', '2.15'], ['POIVRON', '2.99']];
		const missing = parseByPriceColumn(photo(rows), 0, null)!;
		expect(missing.items[1]).toMatchObject({ name: 'MAIS JEUNES GRAINS', priceMissing: true, grossPrice: 0 });
		const filled = parseByPriceColumn(photo(rows), 0, 15.80)!;
		expect(filled.items[1]).toMatchObject({ name: 'MAIS JEUNES GRAINS', grossPrice: 1.57, lowConfidence: true });
		expect(filled.items[1].priceMissing).toBe(false);
	});

	it('leaves the price empty in the preview when it could not be read', () => {
		const item = { name: 'MAIS', quantity: 1, unit: null, unitPrice: null, grossPrice: 0, discount: 0, price: 0, vatCode: null, confidence: 50, lines: [2], lowConfidence: true, priceMissing: true, barcode: null, match: null };
		const receipt = editableFromScan({ input: 'image', draft: { country: 'FR', language: 'fr', currency: 'EUR', storeName: null, storeChain: null, purchasedAt: null, receiptNumber: null, total: null, itemsTotal: 0, warnings: [], items: [item] } }, [], 'EUR', new Date('2026-12-19T12:00:00'));
		expect(receipt.lines[0].grossPrice).toBe('');
	});

	it('uses "N x price" under a name to choose its amount', () => {
		// Each amount one line below its item, as on the E.Leclerc photo.
		const lines = photo([['SHOP', ''], ['BURGER GEANT', ''], ['2 X 1.00€', ''], ['PZ CONC TOM', '2.00'], ['3 X 1.42€', ''], ['MAIS', '4.26'], ['', '1.57']]);
		const parse = parseByPriceColumn(lines, 0, 7.83)!;
		expect(parse.items.map(item => [item.name, item.quantity, item.grossPrice])).toEqual([['BURGER GEANT', 2, 2], ['PZ CONC TOM', 3, 4.26], ['MAIS', 1, 1.57]]);
	});

	it('takes a garbled quantity line with its unit price as a whole number of pieces', () => {
		const lines = photo([['SHOP', ''], ['BURGER GEANT', ''], ['‘ah fh 1,00€', ''], ['CORNICHON', '2.00'], ['OREO', '2.30'], ['TOMATE', '2.15']]);
		const parse = parseByPriceColumn(lines, 0, null)!;
		expect(parse.items[0]).toMatchObject({ name: 'BURGER GEANT', quantity: 2, grossPrice: 2 });
	});

	it('aligns in order and skips what does not fit', () => {
		const names = [0, 1, 2].map(line => ({ first: line, last: line, text: `N${line}`, quantity: 1, unit: null, unitPrice: null, expected: null, perPiece: null }));
		expect(alignNamesToSlots(names, [{ line: 0, amount: 1 }, { line: 2, amount: 3 }])).toEqual([[0, 0], [2, 1]]);
		expect(alignNamesToSlots(names, [{ line: 9, amount: 1 }])).toEqual([]);
	});

	it('does not take a table header as an item', () => {
		expect(isTableHeader('QTE DESCRIPTION PRIX MONTANT T')).toBe(true);
		expect(isTableHeader('Q DESIGNATION P.U. MONT. TVA')).toBe(true);
		expect(isTableHeader('PRIX CASSE')).toBe(false);
	});
});

describe('amounts misread around their digits', () => {
	it('does not glue an EAN to the amount after it', () => {
		expect(trailingAmount('3410532200668 479,90 A')).toMatchObject({ amount: 479.9, rest: '3410532200668' });
		expect(trailingAmount('TOTAL 1 234,56')).toMatchObject({ amount: 1234.56 });
	});

	it('joins an amount with a space read after the comma', () => {
		const receipt = parseReceiptText('CASTORAMA\nRAD EC KENSAL 479,90\nRemise Manuelle -239, 95\nTOTAL 239,95');
		expect(receipt.items[0]).toMatchObject({ grossPrice: 479.9, discount: 239.95, price: 239.95 });
	});

	it('recognises a misread "NET A PAYER" as the total', () => {
		const receipt = parseReceiptText('KERVI\nCREVETTE AMANO 29,40\nNEX-+ SAYER EN EURO : 29,40');
		expect(receipt.total).toBe(29.4);
		expect(receipt.items).toHaveLength(1);
	});
});
