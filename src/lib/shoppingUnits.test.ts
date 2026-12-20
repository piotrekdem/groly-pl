import { describe, expect, it } from 'vitest';
import { catalogUnitPrice, localizeQuantityText, unitKind, unitLabel } from './shoppingUnits';

const PL = { piece: 'szt.', pack: 'opak.' };
const FR = { piece: 'pc', pack: 'paquet' };
const EN = { piece: 'pc', pack: 'pack' };
const DE = { piece: 'Stk.', pack: 'Pkg.' };

describe('units in the interface language', () => {
	it('recognises the stored spellings in four languages', () => {
		expect(['szt', 'szt.', 'sztuka', 'pcs', 'Stück', 'pièce'].map(unitKind)).toEqual(['piece', 'piece', 'piece', 'piece', 'piece', 'piece']);
		expect(['opakowanie', 'opak.', 'paquet', 'Packung'].map(unitKind)).toEqual(['pack', 'pack', 'pack', 'pack']);
		expect(['litr', 'l', 'kg', 'g', 'gr', 'ml'].map(unitKind)).toEqual(['l', 'l', 'kg', 'g', 'g', 'ml']);
		expect(unitKind('słoik')).toBeNull();
		expect(unitKind(null)).toBeNull();
	});

	it('shows szt, sztuka, opakowanie, opak. and litr in PL, FR, EN and DE', () => {
		expect(['szt', 'sztuka', 'opakowanie', 'opak.', 'litr', 'kg', 'g', 'l'].map(unit => unitLabel(unit, FR))).toEqual(['pc', 'pc', 'paquet', 'paquet', 'l', 'kg', 'g', 'l']);
		expect(unitLabel('sztuka', PL)).toBe('szt.');
		expect(unitLabel('opakowanie', EN)).toBe('pack');
		expect(unitLabel('szt', DE)).toBe('Stk.');
		// An unknown unit as stored.
		expect(unitLabel('słoik', FR)).toBe('słoik');
	});

	it('translates units after a number in list quantities, never other words', () => {
		expect(localizeQuantityText('2 szt', FR)).toBe('2 pc');
		expect(localizeQuantityText('1 opakowanie', DE)).toBe('1 Pkg.');
		expect(localizeQuantityText('3 sztuki', EN)).toBe('3 pc');
		expect(localizeQuantityText('1,5 litr', FR)).toBe('1,5 l');
		expect(localizeQuantityText('500g', DE)).toBe('500g');
		expect(localizeQuantityText('2 słoiki', FR)).toBe('2 słoiki');
		expect(localizeQuantityText(null, FR)).toBe('');
	});
});

describe('catalog unit price', () => {
	it('shows a price per gram per kilogram instead of 0,01 € / g', () => {
		expect(catalogUnitPrice({ price: 2.43, quantity: 246, unit: 'g' })).toEqual({ amount: 9.878, unit: 'kg' });
		expect(catalogUnitPrice({ price: 4.99, quantity: 500, unit: null }, 'g')).toEqual({ amount: 9.98, unit: 'kg' });
		expect(catalogUnitPrice({ price: 1.2, quantity: 330, unit: 'ml' })).toEqual({ amount: 3.6364, unit: 'l' });
		expect(catalogUnitPrice({ price: 3.49, quantity: 1, unit: 'kg' })).toEqual({ amount: 3.49, unit: 'kg' });
	});

	it('shows nothing instead of a misleading 0,00 € per pack', () => {
		expect(catalogUnitPrice({ price: 0, quantity: 1, unit: 'opakowanie' })).toBeNull();
		expect(catalogUnitPrice({ price: 1, quantity: 1000, unit: 'opakowanie' })).toBeNull();
		expect(catalogUnitPrice({ price: 2, quantity: 0, unit: 'szt' })).toBeNull();
		expect(catalogUnitPrice({ price: 2.5, quantity: 2, unit: 'opakowanie' })).toEqual({ amount: 1.25, unit: 'opakowanie' });
	});
});
