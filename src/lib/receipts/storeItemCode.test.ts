import { describe, expect, it } from 'vitest';
import { isStoreItemCode, splitStoreItemCode, storeItemStoreKey } from './storeItemCode';
import { parseReceiptText } from './index';

describe('shop article codes before the name', () => {
	it('cuts the leading article code from the name', () => {
		for (const [line, code, name] of [
			['BV19450081 VIS INOX TETE FRAISEE', 'BV19450081', 'VIS INOX TETE FRAISEE'],
			['MO16097 PAPIER PEINT', 'MO16097', 'PAPIER PEINT'],
			['MO88953 COLLE', 'MO88953', 'COLLE'],
			['0134932 ROULEAU 180MM', '0134932', 'ROULEAU 180MM'],
			['MOW02340 BACHE', 'MOW02340', 'BACHE'],
			['MOI57762 GANTS', 'MOI57762', 'GANTS'],
			['HE11366 TERREAU', 'HE11366', 'TERREAU'],
			['MA5855102 POT', 'MA5855102', 'POT']
		]) expect(splitStoreItemCode(line)).toEqual({ name, storeItemCode: code });
	});

	it('leaves sizes, EANs, short numbers and lowercase words in the name', () => {
		for (const line of ['4X125G YAOURT', '500ML LAIT', '1500G FARINE', '3410532200668 CAFE', '1234 CAFE', 'MO123 CAFE', 'Mo88203 cafe', 'TOMATE GRAPPE', 'MO88203']) {
			expect(splitStoreItemCode(line).storeItemCode).toBeNull();
		}
		expect(isStoreItemCode('ABCDEFGHIJ1234X')).toBe(false);
		expect(storeItemStoreKey('Aravie – Lorient')).toBe('aravielorient');
	});
});

describe('pure-digit article codes in front of the name', () => {
	const items = (...rows: string[]) => parseReceiptText(['E.LECLERC', 'TICKET', ...rows, 'TOTAL 20,00 €'].join('\n')).items
		.map(item => [item.name, item.storeItemCode ?? null, item.code ?? null, item.quantity]);

	it('cuts a 5–8 digit code from the name and keeps it as the store article code', () => {
		expect(splitStoreItemCode('0134929 PÂTÉ DE LLE POLONAIS')).toEqual({ name: 'PÂTÉ DE LLE POLONAIS', storeItemCode: '0134929' });
		expect(items('0134929 PÂTÉ DE LLE POLONAIS 3,99 €', '00987 MERGUEZ X6 4,20 €')).toEqual([
			['PÂTÉ DE LLE POLONAIS', '0134929', null, 1],
			['MERGUEZ X6', '00987', null, 1]
		]);
	});

	it('never takes a count, a weight or an EAN for one', () => {
		expect(splitStoreItemCode('2 X YAOURT')).toEqual({ name: '2 X YAOURT', storeItemCode: null });
		expect(splitStoreItemCode('500 G CAFE')).toEqual({ name: '500 G CAFE', storeItemCode: null });
		expect(splitStoreItemCode('5901234123457 MLEKO')).toEqual({ name: '5901234123457 MLEKO', storeItemCode: null });
		expect(isStoreItemCode('96385074')).toBe(false);
		// An 8-digit code is left for the barcode step, never a shop code.
		expect(items('96385074 BISCUITS 2,10 €')).toEqual([['BISCUITS', null, '96385074', 1]]);
	});
});
