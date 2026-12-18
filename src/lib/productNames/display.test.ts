import { describe, expect, it } from 'vitest';
import { allProductNames, localizedProductName } from './display';

const product = { name: 'Mleko', nameLocale: 'pl', names: [{ locale: 'fr', name: 'Lait' }, { locale: 'en', name: 'Milk' }] };

describe('localizedProductName', () => {
	it('shows the name in the app language', () => {
		expect(localizedProductName(product, 'fr')).toBe('Lait');
		expect(localizedProductName(product, 'pl')).toBe('Mleko');
	});

	it('falls back to the base name without a translation or language', () => {
		expect(localizedProductName(product, 'de')).toBe('Mleko');
		expect(localizedProductName(product, null)).toBe('Mleko');
		expect(localizedProductName({ name: 'Pierogi' }, 'fr')).toBe('Pierogi');
	});
});

describe('allProductNames', () => {
	it('lists the base name first and drops repeats', () => {
		expect(allProductNames({ ...product, names: [...product.names, { locale: 'de', name: 'Milk' }] })).toEqual(['Mleko', 'Lait', 'Milk']);
	});
});
