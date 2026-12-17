import { describe, expect, it } from 'vitest';
import { findMatchingShoppingProduct } from './shopping-product-matcher';

const product = (overrides: Partial<{ id: string; name: string; brand: string | null; unit: string | null; barcode: string | null }> = {}) => ({
	id: 'existing',
	name: 'Mleko półtłuste',
	brand: null,
	unit: 'litr',
	...overrides
});

describe('shopping product matcher', () => {
	it('normalizes Polish ł and diacritics', () => {
		expect(findMatchingShoppingProduct([product()], { name: 'Mleko poltluste', unit: 'l' })?.id).toBe('existing');
	});

	it('matches equivalent litre words and symbols across languages', () => {
		for (const unit of ['l', 'liter', 'litre', 'litro', 'litri', 'litre', 'литр']) {
			expect(findMatchingShoppingProduct([product({ name: 'Milk 1 L', unit: 'l' })], { name: 'Milk 1000 ml', unit })?.id).toBe('existing');
		}
	});

	it('normalizes multilingual weight and volume sizes', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Flour 1 kg', unit: 'kg' })], { name: 'Flour 1000 grammes', unit: 'g' })?.id).toBe('existing');
		expect(findMatchingShoppingProduct([product({ name: 'Juice 1 litro', unit: 'l' })], { name: 'Juice 100 cl', unit: 'cl' })?.id).toBe('existing');
	});

	it('matches a small typo in a product token', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Mleko półtłuste' })], { name: 'Mleko poltlusta', unit: 'litr' })?.id).toBe('existing');
	});

	it('does not merge different package sizes', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Milk 1 L' })], { name: 'Milk 1.5 L', unit: 'l' })).toBeUndefined();
	});

	it('does not merge conflicting known brands', () => {
		expect(findMatchingShoppingProduct([product({ brand: 'Brand A' })], { name: 'Mleko półtłuste', brand: 'Brand B', unit: 'litr' })).toBeUndefined();
	});

	it('does not fuzzy-match unrelated short product names', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Masło' })], { name: 'Maso', unit: 'litr' })).toBeUndefined();
	});

	it('keeps barcode as the strongest identifier', () => {
		expect(findMatchingShoppingProduct([product({ barcode: '12345678' })], { name: 'Different product', barcode: '12345678' })?.id).toBe('existing');
	});
	it('matches decimal-comma package sizes after unit conversion', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Milk 1,5 l', unit: 'l' })], { name: 'Milk 1500 ml', unit: 'ml' })?.id).toBe('existing');
	});

	it('does not match when only one product has a known package size', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Milk 1 L', unit: 'l' })], { name: 'Milk', unit: 'l' })).toBeUndefined();
	});

	it('does not match equivalent names when known units conflict', () => {
		expect(findMatchingShoppingProduct([product({ name: 'Natural yoghurt', unit: 'kg' })], { name: 'Natural yoghurt', unit: 'l' })).toBeUndefined();
	});

	it('normalizes brand accents and case before comparing brands', () => {
		expect(findMatchingShoppingProduct(
			[product({ name: 'Mleko półtłuste', brand: 'ÉCO Lait' })],
			{ name: 'Mleko poltluste', brand: 'eco lait', unit: 'litr' }
		)?.id).toBe('existing');
	});

});
