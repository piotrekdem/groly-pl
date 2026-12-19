import { describe, expect, it } from 'vitest';
import { STALE_PRICE_MONTHS, isStalePrice, lineCost, packageAmount, packageSize, parseListQuantity, priceRates } from './shoppingQuantity';
import { canonicalShoppingUnit } from './shoppingVoiceParser';

describe('parseListQuantity', () => {
	it.each([
		['', 1, 'piece', null],
		['   ', 1, 'piece', null],
		['3', 3, 'piece', null],
		['3 szt.', 3, 'piece', null],
		['3 sztuki', 3, 'piece', null],
		['x3', 3, 'piece', null],
		['3x', 3, 'piece', null],
		['3 × ', 3, 'piece', null],
		['2 pièces', 2, 'piece', null],
		['2 Stück', 2, 'piece', null],
		['2 opak.', 2, 'piece', 'opak.'],
		['2 słoiki', 2, 'piece', 'słoik'],
		['1 mały słoik', 1, 'piece', 'słoik'],
		['2 bocaux', 2, 'piece', 'słoik'],
		['1 head', 1, 'piece', 'główka'],
		['1,5 kg', 1500, 'g', null],
		['1.5 kg', 1500, 'g', null],
		['1,5kg', 1500, 'g', null],
		['2 kilos', 2000, 'g', null],
		['20 dag', 200, 'g', null],
		['250 g', 250, 'g', null],
		['500 Gramm', 500, 'g', null],
		['1/2 kg', 500, 'g', null],
		['½ l', 500, 'ml', null],
		['1 l', 1000, 'ml', null],
		['1,5 litre', 1500, 'ml', null],
		['500 ml', 500, 'ml', null],
		['33 cl', 330, 'ml', null]
	])('reads "%s" as %s %s', (text, amount, base, unit) => {
		expect(parseListQuantity(text)).toEqual({ amount, base, unit });
	});

	it('reads the quantities the list parser writes', () => {
		expect(parseListQuantity('1.5 kg')).toEqual({ amount: 1500, base: 'g', unit: null });
		expect(parseListQuantity('2 szt.')).toEqual({ amount: 2, base: 'piece', unit: null });
		expect(canonicalShoppingUnit('Kilogramm')).toBe('kg');
		expect(canonicalShoppingUnit('nic')).toBeNull();
	});

	it('never guesses text that is not a quantity', () => {
		for (const text of ['dużo', 'na obiad', '2 duże opakowania po 500 g', '0', '0 kg', '-1', '1/0 kg', '2 mile', 'kg']) {
			expect(parseListQuantity(text), text).toBeNull();
		}
		expect(parseListQuantity(null)).toEqual({ amount: 1, base: 'piece', unit: null });
	});
});

describe('package sizes', () => {
	it('reads the size of a package from a name or a unit field', () => {
		expect(packageAmount('Pâtes coquillettes 500G')).toEqual({ amount: 500, base: 'g' });
		expect(packageAmount('Mleko 3,2% 1L')).toEqual({ amount: 1000, base: 'ml' });
		expect(packageAmount('Cola 33cl')).toEqual({ amount: 330, base: 'ml' });
		expect(packageAmount('Mąka 1,5 kg')).toEqual({ amount: 1500, base: 'g' });
		expect(packageAmount('500 ml')).toEqual({ amount: 500, base: 'ml' });
		expect(packageAmount('Masło extra')).toBeNull();
		expect(packageAmount('Mleko 3,2%')).toBeNull();
		expect(packageAmount('7up')).toBeNull();
		expect(packageAmount(null)).toBeNull();
	});

	it('keeps the matcher keys', () => {
		expect(packageSize('Lait 1 L')).toBe('ml:1000');
		expect(packageSize('Lait 100cl')).toBe('ml:1000');
		expect(packageSize('Beurre 0,25 kg')).toBe('g:250');
		expect(packageSize('Beurre')).toBeNull();
	});
});

describe('priceRates and lineCost', () => {
	const apples = { name: 'Jabłka' };

	it('prices a weighed quantity from a price per kilogram', () => {
		// 3,11 for 1,25 kg is 2,488 per kg; 1,5 kg costs 3,732 -> 3,73.
		const rates = priceRates({ price: 3.11, quantity: 1.25, unit: 'kg' }, apples);
		expect(rates).toEqual([{ price: 3.11, per: 1250, base: 'g' }]);
		expect(lineCost(parseListQuantity('1,5 kg'), rates)).toMatchObject({ status: 'priced', cost: 3.73, base: 'g' });
		expect(lineCost(parseListQuantity('50 dag'), rates)).toMatchObject({ status: 'priced', cost: 1.24 });
		expect(lineCost(parseListQuantity('250 g'), rates)).toMatchObject({ status: 'priced', cost: 0.62 });
	});

	it('prices volumes in millilitres', () => {
		const rates = priceRates({ price: 5.98, quantity: 2, unit: 'l' }, { name: 'Sok' });
		expect(lineCost(parseListQuantity('1,5 l'), rates)).toMatchObject({ status: 'priced', cost: 4.49 });
		expect(lineCost(parseListQuantity('330 ml'), rates)).toMatchObject({ status: 'priced', cost: 0.99 });
	});

	it('prices pieces by the unit price of the observation', () => {
		const rates = priceRates({ price: 6.98, quantity: 2, unit: null }, { name: 'Mleko' });
		expect(lineCost(parseListQuantity(''), rates)).toMatchObject({ status: 'priced', cost: 3.49, unitPrice: 3.49 });
		expect(lineCost(parseListQuantity('3 szt.'), rates)).toMatchObject({ status: 'priced', cost: 10.47 });
		expect(lineCost(parseListQuantity('2 opak.'), rates)).toMatchObject({ status: 'priced', cost: 6.98 });
	});

	it('turns a weight into packages when the product name states the package size', () => {
		// 1 kg of pasta sold as 500 g packages at 1,35 each = 2 packages.
		const pasta = priceRates({ price: 2.7, quantity: 2, unit: null }, { name: 'Pâtes coquillettes 500G' });
		expect(lineCost(parseListQuantity('1 kg'), pasta)).toMatchObject({ status: 'priced', cost: 2.7, base: 'g' });
		expect(lineCost(parseListQuantity('750 g'), pasta)).toMatchObject({ status: 'priced', cost: 2.03 });
		expect(lineCost(parseListQuantity('3'), pasta)).toMatchObject({ status: 'priced', cost: 4.05, base: 'piece' });
		// The size may also sit in the product's unit field.
		const milk = priceRates({ price: 1.15, quantity: 1, unit: null }, { name: 'Lait demi-écrémé', unit: '1 l' });
		expect(lineCost(parseListQuantity('2 l'), milk)).toMatchObject({ status: 'priced', cost: 2.3 });
		// Bought by weight, asked by the piece: "2 szt." of 250 g butter priced per kg.
		const butter = priceRates({ price: 9.96, quantity: 1, unit: 'kg' }, { name: 'Masło 250 g' });
		expect(lineCost(parseListQuantity('2 szt.'), butter)).toMatchObject({ status: 'priced', cost: 4.98, base: 'piece' });
	});

	it('does not mix masses, volumes and pieces without a package size', () => {
		const perPiece = priceRates({ price: 1.2, quantity: 1, unit: null }, apples);
		expect(lineCost(parseListQuantity('2 kg'), perPiece)).toEqual({ status: 'unit_mismatch' });
		const perKg = priceRates({ price: 4.99, quantity: 1, unit: 'kg' }, apples);
		expect(lineCost(parseListQuantity('3'), perKg)).toEqual({ status: 'unit_mismatch' });
		expect(lineCost(parseListQuantity('1 l'), perKg)).toEqual({ status: 'unit_mismatch' });
		// A volume package does not price a mass.
		const juice = priceRates({ price: 3, quantity: 1, unit: null }, { name: 'Sok 1L' });
		expect(lineCost(parseListQuantity('1 kg'), juice)).toEqual({ status: 'unit_mismatch' });
	});

	it('reports an unreadable quantity and ignores invalid prices', () => {
		expect(lineCost(parseListQuantity('na obiad'), priceRates({ price: 2, quantity: 1, unit: null }, apples))).toEqual({ status: 'unknown_quantity' });
		expect(priceRates({ price: 2, quantity: 0, unit: null }, apples)).toEqual([]);
		expect(priceRates({ price: Number.NaN, quantity: 1, unit: null }, apples)).toEqual([]);
		expect(lineCost(parseListQuantity('1'), [])).toEqual({ status: 'unit_mismatch' });
	});

	it('rounds the line cost to cents only at the end, half away from zero', () => {
		// 2,01 for 2 pieces: one piece is 1,005 -> 1,01 (not 1,00 from float drift).
		expect(lineCost(parseListQuantity('1'), priceRates({ price: 2.01, quantity: 2, unit: null }, apples))).toMatchObject({ cost: 1.01 });
		// 0,10 per 3 pieces, 10 pieces: 0,3333… -> 0,33, not 10 × 0,03.
		expect(lineCost(parseListQuantity('10'), priceRates({ price: 0.1, quantity: 3, unit: null }, apples))).toMatchObject({ cost: 0.33 });
	});
});

describe('isStalePrice', () => {
	const now = Date.UTC(2026, 11, 19, 12);
	it(`flags prices older than ${STALE_PRICE_MONTHS} calendar months`, () => {
		expect(isStalePrice(Date.UTC(2025, 11, 19, 13), now)).toBe(false);
		expect(isStalePrice(Date.UTC(2025, 11, 19, 11), now)).toBe(true);
		expect(isStalePrice(Date.UTC(2026, 5, 1), now)).toBe(false);
		expect(isStalePrice(Date.UTC(2024, 0, 1), now)).toBe(true);
	});
});
