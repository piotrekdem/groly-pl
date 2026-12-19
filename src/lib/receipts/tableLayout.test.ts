import { describe, expect, it } from 'vitest';
import { normalizeLines, parseReceiptText } from './index';
import { parseByRecords, recordShape, resolveRecord } from './tableLayout';

const ARAVIE = `ARAVIE
EUROLIAN 3
Ticket
Vente
Q DESIGNATION P.U. MONT. TVA
4X MOI60097 Boisson 1,69 6,76 A
Rafraichissante avec Jus
2X MOW62065 Boisson à 2,19 4,38 A
la Cerise 1L ODESSKIJ
12X MOI60978 Boisson 1,79 21,48 A
Jus de Pomme et Cerise
1X MO92172 Nougatine à 1,45 1,45 A
base de graines de
Nombre de lignes:4
TOTAL HT:31,01€
TOTAL TVA:3,06€
TOTAL TTC:34,07€`;

describe('records: quantity X code first (ARAVIE)', () => {
	it('reads quantity, code, the name on two lines and the amount column', () => {
		const receipt = parseReceiptText(ARAVIE);
		expect(receipt.storeName).toBe('ARAVIE');
		expect(receipt.total).toBe(34.07);
		expect(receipt.items.map(item => [item.name, item.code, item.quantity, item.unitPrice, item.grossPrice, item.arithmetic])).toEqual([
			['Boisson Rafraichissante avec Jus', 'MOI60097', 4, 1.69, 6.76, 'ok'],
			['Boisson à la Cerise 1L ODESSKIJ', 'MOW62065', 2, 2.19, 4.38, 'ok'],
			['Boisson Jus de Pomme et Cerise', 'MOI60978', 12, 1.79, 21.48, 'ok'],
			['Nougatine à base de graines de', 'MO92172', 1, 1.45, 1.45, 'ok']
		]);
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('item_count_mismatch');
	});

	it('restores an amount that lost one digit from quantity and unit price', () => {
		const receipt = parseReceiptText(ARAVIE.replace('1,79 21,48', '1,79 91,48'));
		expect(receipt.items[2]).toMatchObject({ grossPrice: 21.48, arithmetic: 'restored', lowConfidence: true });
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
	});

	it('finds the shape only with three record starts', () => {
		const lines = normalizeLines(ARAVIE);
		expect(recordShape(lines, 0, lines.length)).toBe('quantity_code');
		expect(recordShape(normalizeLines('MASLO 7,99\n2 X 3,49 6,98\nCHLEB 4,50'), 0, 3)).toBeNull();
	});
});

describe('records: name, then the code line with the amounts', () => {
	it('Castorama: EAN under the name, a manual discount and a recycling note', () => {
		const receipt = parseReceiptText(`castorama
Quimper
QTE DESCRIPTION PRIX MONTANT T
1 SSE KELUD SLIM VENTIL 1500W BL
3410532200668 479,90 V5
dont recyclage 2,17
Remise Manuelle -239,95
1 RAD EC KENSAL 1447W V BLC 180X50
3663602428756 364,90 V5
1 KIT THER.EQ M30X1.5CERTITA0.38
3540730003157 36,90 V5
NOMBRE D'ARTICLES: 3
TOTAL 641,75 €`);
		expect(receipt.storeName).toBe('Castorama');
		expect(receipt.items.map(item => [item.name, item.code, item.price])).toEqual([
			['SSE KELUD SLIM VENTIL 1500W BL', '3410532200668', 239.95],
			['RAD EC KENSAL 1447W V BLC 180X50', '3663602428756', 364.9],
			['KIT THER.EQ M30X1.5CERTITA0.38', '3540730003157', 36.9]
		]);
		expect(receipt.items[0].discount).toBe(239.95);
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
	});

	it('Les Jardins de Kervi: "xN (2)" after the name, then code, unit price and amount', () => {
		const receipt = parseReceiptText(`LES JARDINS DE KERVI
29000 QUIMPER
Vous avez été reçu par SD
EPI MAIS JAUNE NUTRIMEAL P x1 (2)
2524735 6,50 6,50
APISTOGRAMMA CACATUOIDES x2 (2)
2254267 10,51 21,02
CREVETTE AMANO 3.5-4CM x6 (2)
4061506 4,90 29,40
NET A PAYER EN EURO : 56,92
Nombre d'articles : 9`);
		expect(receipt.items.map(item => [item.name, item.quantity, item.unitPrice, item.grossPrice, item.arithmetic])).toEqual([
			['EPI MAIS JAUNE NUTRIMEAL P', 1, 6.5, 6.5, 'ok'],
			['APISTOGRAMMA CACATUOIDES', 2, 10.51, 21.02, 'ok'],
			['CREVETTE AMANO 3.5-4CM', 6, 4.9, 29.4, 'ok']
		]);
		expect(receipt.total).toBe(56.92);
		expect(receipt.warnings.map(warning => warning.code)).toEqual([expect.stringMatching(/date_missing/u)]);
	});

	it('keeps a record whose amounts were lost with an empty price', () => {
		const parse = parseByRecords(normalizeLines(`SHOP
MIX TROPIC BLISTER 100G x1 (2)
1908084 3,95 3,95
BETTA FEMELLE x1 (2)
:3,B064 4S
CREVETTE AMANO x6 (2)
4061506 4,90 29,40`), 0, null)!;
		expect(parse.items.map(item => [item.name, item.priceMissing ?? false])).toEqual([['MIX TROPIC BLISTER 100G', false], ['BETTA FEMELLE', true], ['CREVETTE AMANO', false]]);
	});
});

describe('quantity x unit price = amount', () => {
	it('checks, completes and restores the three numbers', () => {
		expect(resolveRecord(4, [1.69, 6.76], [])).toEqual({ quantity: 4, unitPrice: 1.69, amount: 6.76, arithmetic: 'ok' });
		expect(resolveRecord(null, [3.29, 9.87], [])).toEqual({ quantity: 3, unitPrice: 3.29, amount: 9.87, arithmetic: 'ok' });
		expect(resolveRecord(12, [1.79, 91.48], [])).toEqual({ quantity: 12, unitPrice: 1.79, amount: 21.48, arithmetic: 'restored' });
		expect(resolveRecord(2, [2.19, 5.55], [])).toMatchObject({ amount: 5.55, arithmetic: 'failed' });
		// "1,45 145": the amount printed without its comma.
		expect(resolveRecord(1, [1.45], [145])).toEqual({ quantity: 1, unitPrice: 1.45, amount: 1.45, arithmetic: 'ok' });
		expect(resolveRecord(null, [0.99], [198])).toEqual({ quantity: 2, unitPrice: 0.99, amount: 1.98, arithmetic: 'ok' });
		expect(resolveRecord(1, [], [])).toEqual({ quantity: 1, unitPrice: null, amount: null, arithmetic: null });
		// "2X ... 1,79 158" and "2X ... 1,59 18": the amount lost its comma and a digit.
		expect(resolveRecord(2, [1.79], [158])).toEqual({ quantity: 2, unitPrice: 1.79, amount: 3.58, arithmetic: 'restored' });
		expect(resolveRecord(2, [1.59], [18])).toEqual({ quantity: 2, unitPrice: 1.59, amount: 3.18, arithmetic: 'restored' });
		expect(resolveRecord(2, [1.59], [77])).toMatchObject({ amount: 1.59, arithmetic: null });
	});

	it('opens a record on a code whose quantity was cut off or glued to it', () => {
		const parse = parseByRecords(normalizeLines(`ARAVIE
4X MOI60097 Boisson 1,69 6,76 A
Rafraichissante avec Jus
1XBV19280320 1,50 1,50 A
Gaufrette en forme de
MOW57204 6,20 6,20 A
Assaisonnement Vegeta
2X MO88953 Caramels 1,99 3,98 A
mous fait Krowka`), 0, null)!;
		expect(parse.items.map(item => [item.code, item.quantity, item.grossPrice, item.arithmetic])).toEqual([
			['MOI60097', 4, 6.76, 'ok'], ['BV19280320', 1, 1.5, 'ok'], ['MOW57204', 1, 6.2, 'ok'], ['MO88953', 2, 3.98, 'ok']
		]);
		expect(parse.items[2].name).toBe('Assaisonnement Vegeta');
	});
});
