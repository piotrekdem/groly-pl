import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { detectReceiptCountry, findPurchaseDate, normalizeLines, parseAmount, parseReceiptText, trailingAmount, type ReceiptTextLine } from './index';
import { STORE_CHAINS, findStoreChain } from './stores';

const fixture = (name: string): ReceiptTextLine[] => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const summary = (text: string | ReceiptTextLine[], country?: 'PL' | 'FR') =>
	parseReceiptText(text, { country }).items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.grossPrice, item.discount, item.price]);

describe('amounts', () => {
	it('parses Polish and French amounts', () => {
		expect(parseAmount('7,99')).toBe(7.99);
		expect(parseAmount('-1,00')).toBe(-1);
		expect(parseAmount('1 234,56')).toBe(1234.56);
		expect(parseAmount('12.50')).toBe(12.5);
		expect(parseAmount('7,9')).toBeNull();
		expect(parseAmount('779-10')).toBeNull();
	});

	it('splits the VAT code off the amount, also when OCR misreads it', () => {
		expect(trailingAmount('MASLO EXTRA 200G 1 x7,99 7,99A')).toEqual({ rest: 'MASLO EXTRA 200G 1 x7,99', amount: 7.99, vatCode: 'A' });
		expect(trailingAmount('ZIEMNIAKI 1,234 x3,49 4,310')).toMatchObject({ amount: 4.31, vatCode: 'C' });
		expect(trailingAmount('LAIT DEMI ECREME 1,15 €')).toMatchObject({ rest: 'LAIT DEMI ECREME', amount: 1.15, vatCode: null });
		expect(trailingAmount('PAIN DE MIE 2,50 B')).toMatchObject({ amount: 2.5, vatCode: 'B' });
		expect(trailingAmount('NIP 779-10-11-327')).toBeNull();
	});
});

describe('purchase date and time', () => {
	const at = (...texts: string[]) => findPurchaseDate(normalizeLines(texts.join('\n')));
	it('reads Polish and French formats', () => {
		expect(at('2026-12-18 19:22 nr wydr. 123456')).toBe('2026-12-18T19:22');
		expect(at('18-12-2026', '08:05:41')).toBe('2026-12-18T08:05');
		expect(at('18.12.2026 7:05')).toBe('2026-12-18T07:05');
		expect(at('18/12/2026 19:22:05 CAISSE 012')).toBe('2026-12-18T19:22');
		expect(at('LE 18/12/26 A 19h22')).toBe('2026-12-18T19:22');
		expect(at('18/12/2026')).toBe('2026-12-18');
	});

	it('ignores impossible dates and other numbers', () => {
		expect(at('32/13/2026', 'TEL 01 42 00 00 00')).toBeNull();
		expect(at('SIRET 451 321 335 00012')).toBeNull();
	});
});

describe('store, country and currency', () => {
	it('recognises every listed chain from its header line', () => {
		const headers: Record<string, string> = {
			Biedronka: 'Jeronimo Martins Polska S.A.', 'Żabka': 'Żabka Polska sp. z o.o.', Lidl: 'Lidl sp. z o.o. sp.k.',
			Kaufland: 'KAUFLAND POLSKA MARKETY', Auchan: 'AUCHAN POLSKA', Carrefour: 'CARREFOUR MARKET', 'E.Leclerc': 'E.LECLERC',
			'Intermarché': 'INTERMARCHÉ SUPER', Monoprix: 'MONOPRIX'
		};
		for (const [name, header] of Object.entries(headers)) {
			expect(findStoreChain(normalizeLines(`${header}\nul. Prosta 1`))?.name, header).toBe(name);
		}
		expect(STORE_CHAINS.map(chain => chain.name)).toEqual(expect.arrayContaining(Object.keys(headers)));
	});

	it('detects the country from receipt keywords and the chain', () => {
		expect(detectReceiptCountry(normalizeLines('PARAGON FISKALNY\nSUMA PLN 10,00'))).toBe('PL');
		expect(detectReceiptCountry(normalizeLines('TOTAL A PAYER 10,00 €\nTVA 5,5%'))).toBe('FR');
		expect(detectReceiptCountry(normalizeLines('LIDL\nMLEKO 3,49'))).toBeNull();
		expect(detectReceiptCountry(normalizeLines('MLEKO 3,49'), 'PL')).toBe('PL');
		const lidlFr = parseReceiptText('LIDL\nLAIT 1,15\nTOTAL 1,15 EUR\nMERCI');
		expect(lidlFr).toMatchObject({ country: 'FR', currency: 'EUR', storeName: 'Lidl' });
	});

	it('uses the first header line when the chain is unknown', () => {
		expect(parseReceiptText('Sklep Spożywczy U Basi\nul. Polna 3, 00-001 Warszawa\nNIP 123-456-78-90\nPARAGON FISKALNY\nMLEKO 3,49C\nSUMA PLN 3,49').storeName).toBe('Sklep Spożywczy U Basi');
	});
});

const POLISH = `Biedronka
Jeronimo Martins Polska S.A.
NIP 779-10-11-327
2026-12-18 19:22 nr wydr. 123456
PARAGON FISKALNY
MASLO EXTRA 200G 1 x7,99 7,99A
MLEKO UHT 3,2% 1L
2 x3,49 6,98C
Rabat MASLO -1,00A
ZIEMNIAKI LUZ 1,234 x3,49 4,31C
CHLEB ZYTNI 500G 1 x5,29 5,29C
OPUST -0,29C
BAGIETKA 3 * 2,49 7,47 C
SPRZEDAZ OPODATK. A 6,99
PTU A 23,00% 1,31
SUMA PTU 1,94
SUMA PLN 30,75
KARTA PLATNICZA 30,75`;

describe('Polish receipt', () => {
	it('reads regular, weighed and two-line items, VAT letters and discounts', () => {
		expect(summary(POLISH)).toEqual([
			['MASLO EXTRA 200G', 1, null, 7.99, 7.99, 1, 6.99],
			['MLEKO UHT 3,2% 1L', 2, null, 3.49, 6.98, 0, 6.98],
			['ZIEMNIAKI LUZ', 1.234, 'kg', 3.49, 4.31, 0, 4.31],
			['CHLEB ZYTNI 500G', 1, null, 5.29, 5.29, 0.29, 5],
			['BAGIETKA', 3, null, 2.49, 7.47, 0, 7.47]
		]);
		const receipt = parseReceiptText(POLISH);
		expect(receipt).toMatchObject({ country: 'PL', currency: 'PLN', storeName: 'Biedronka', purchasedAt: '2026-12-18T19:22', total: 30.75, itemsTotal: 30.75, warnings: [] });
		expect(receipt.items.map(item => item.vatCode)).toEqual(['A', 'C', 'C', 'C', 'C']);
		expect(receipt.items[1].lines).toEqual([6, 7]);
	});

	it('reads real Tesseract output with confidence and flags the wrong total', () => {
		const receipt = parseReceiptText(fixture('pl-ocr.json'));
		expect(receipt).toMatchObject({ country: 'PL', currency: 'PLN', storeName: 'Biedronka', purchasedAt: '2026-12-18T19:22', total: 41.22 });
		expect(receipt.items.map(item => [item.name, item.quantity, item.price, item.confidence])).toEqual([
			['MASLO EXTRA 200G', 1, 6.99, 88],
			['MLEKO 3,2% 1L', 2, 6.98, 91],
			['CHLEB ZYTNI 500G', 1, 5.29, 84],
			['ZIEMNIAKI LUZ', 1.234, 4.31, 83],
			['BAGIETKA', 3, 7.47, 88],
			['JOGURT NATURALNY', 1, 2.19, 87],
			['SER GOUDA PLASTRY', 1, 6.99, 91]
		]);
		// The test receipt prints SUMA 41,22 although the discount makes it 40,22.
		expect(receipt.warnings).toEqual([{ code: 'total_mismatch', total: 41.22, itemsTotal: 40.22, difference: 1 }]);
	});
});

const FRENCH = `MONOPRIX
12 RUE DE LA PAIX 75002 PARIS
SIRET 451 321 335 00012
LAIT DEMI ECREME UHT 1L 1,15 €
YAOURT NATURE X4
2 x 1,60 € 3,20 €
BEURRE DOUX 250G 2,49 €
RÉDUCTION BEURRE -0,40 €
POMMES GOLDEN
0,532 kg x 2,99 €/kg 1,59 €
PAIN DE MIE 2,50 €
2 X 1,25
REMISE IMMEDIATE -0,50
SOUS-TOTAL 10,23
TOTAL TVA 0,53
TOTAL A PAYER 9,73 €
CB 9,73
LE 18/12/26 A 19h22`;

describe('French receipt', () => {
	it('reads quantity lines, weighed items and discounts', () => {
		expect(summary(FRENCH)).toEqual([
			['LAIT DEMI ECREME UHT 1L', 1, null, 1.15, 1.15, 0, 1.15],
			['YAOURT NATURE X4', 2, null, 1.6, 3.2, 0, 3.2],
			['BEURRE DOUX 250G', 1, null, 2.49, 2.49, 0.4, 2.09],
			['POMMES GOLDEN', 0.532, 'kg', 2.99, 1.59, 0, 1.59],
			['PAIN DE MIE', 2, null, 1.25, 2.5, 0.5, 2]
		]);
		expect(parseReceiptText(FRENCH)).toMatchObject({
			country: 'FR', currency: 'EUR', storeName: 'Monoprix', purchasedAt: '2026-12-18T19:22', total: 9.73, itemsTotal: 10.03,
			warnings: [{ code: 'total_mismatch', total: 9.73, itemsTotal: 10.03, difference: -0.3 }]
		});
	});

	it('takes the amount to pay, not the subtotal or the VAT total', () => {
		const receipt = parseReceiptText('CARREFOUR\nEAU 3,20\nSOUS-TOTAL 3,20\nTOTAL TVA 0,17\nTOTAL A PAYER 3,20 EUR');
		expect(receipt.total).toBe(3.2);
		expect(receipt.warnings).toEqual([{ code: 'date_missing' }]);
	});

	it('reads real Tesseract output', () => {
		const receipt = parseReceiptText(fixture('fr-ocr.json'));
		expect(receipt).toMatchObject({ country: 'FR', currency: 'EUR', storeName: 'Carrefour', purchasedAt: '2026-12-18T19:22', total: 12.32, itemsTotal: 12.32, warnings: [] });
		expect(receipt.items.map(item => [item.name, item.quantity, item.unit, item.price])).toEqual([
			['LAIT DEMI ECREME UHT 1L', 1, null, 1.15],
			['BEURRE DOUX 250G', 2, null, 2.49],
			['PAIN DE MIE', 1, null, 2],
			['POMMES GOLDEN', 0.532, 'kg', 1.59],
			['FROMAGE BLANC 500G', 1, null, 1.89],
			['EAU MINERALE 6X1,5L', 1, null, 3.2]
		]);
		expect(receipt.items.every(item => typeof item.confidence === 'number')).toBe(true);
	});
});

describe('warnings', () => {
	it('flags low OCR confidence by line', () => {
		const receipt = parseReceiptText([
			{ text: 'PARAGON FISKALNY', confidence: 95 },
			{ text: 'MLEKO 3,49C', confidence: 41 },
			{ text: 'CHLEB 5,29C', confidence: 90 },
			{ text: 'SUMA PLN 8,78', confidence: 93 }
		]);
		expect(receipt.items.map(item => item.confidence)).toEqual([41, 90]);
		expect(receipt.warnings).toContainEqual({ code: 'low_confidence', lines: [1] });
	});

	it('reports a discount before any item, a missing total and an unknown country', () => {
		const receipt = parseReceiptText('RABAT -1,00\nMLEKO 3,49');
		expect(receipt.warnings).toEqual(expect.arrayContaining([
			{ code: 'discount_without_item', amount: 1, line: 0 }, { code: 'total_missing' }, { code: 'country_unknown' }, { code: 'date_missing' }
		]));
		expect(parseReceiptText('', { country: 'FR' }).warnings).toContainEqual({ code: 'no_items' });
	});

	it('uses the forced country even when the text points elsewhere', () => {
		// The printed currency still wins: the receipt says PLN.
		expect(parseReceiptText('PARAGON FISKALNY\nMLEKO 3,49C\nSUMA PLN 3,49', { country: 'FR' })).toMatchObject({ country: 'FR', currency: 'PLN' });
		expect(parseReceiptText('MLEKO 3,49\nCHLEB 2,00', { country: 'FR' })).toMatchObject({ country: 'FR', currency: 'EUR', language: 'fr' });
	});
});
