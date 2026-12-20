import { describe, expect, it } from 'vitest';
import { isStoreItemCode, splitStoreItemCode, storeItemStoreKey } from './storeItemCode';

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
