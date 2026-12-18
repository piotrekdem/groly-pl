import { describe, expect, it } from 'vitest';
import { allProductNames, buildDisplayNameIndex, localizedProductName, resolveItemDisplayName } from './display';
import { catalogNameKey } from '#lib/shoppingVoiceParser';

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

describe('shared shopping list in two languages', () => {
	// The Polish user's catalog: one product with its French, English and German names.
	const catalog = [{ name: 'Mleko', nameLocale: 'pl', names: [{ locale: 'fr', name: 'Lait' }, { locale: 'en', name: 'Milk' }, { locale: 'de', name: 'Milch' }] }];
	const index = buildDisplayNameIndex(catalog, catalogNameKey);

	it('shows an item added as "Lait" as "Mleko" to a Polish viewer', () => {
		expect(resolveItemDisplayName(index, 'Lait', 'pl', catalogNameKey)).toBe('Mleko');
	});

	it('shows an item added as "Mleko" as "Lait" to a French viewer', () => {
		expect(resolveItemDisplayName(index, 'Mleko', 'fr', catalogNameKey)).toBe('Lait');
		expect(resolveItemDisplayName(index, 'mleka', 'fr', catalogNameKey)).toBe('Lait');
	});

	it('falls back to the base name, then to the stored text', () => {
		const partial = buildDisplayNameIndex([{ name: 'Mleko owsiane', nameLocale: 'pl', names: [{ locale: 'en', name: 'Oat milk' }] }], catalogNameKey);
		expect(resolveItemDisplayName(partial, 'Oat milk', 'de', catalogNameKey)).toBe('Mleko owsiane');
		expect(resolveItemDisplayName(index, 'Pierogi', 'fr', catalogNameKey)).toBe('Pierogi');
		// No prefix matches: "Lait de coco" is not "Lait".
		expect(resolveItemDisplayName(index, 'Lait de coco', 'pl', catalogNameKey)).toBe('Lait de coco');
	});

	it('prefers the earlier (own) catalog when two products share a name', () => {
		const both = buildDisplayNameIndex([...catalog, { name: 'Lait', nameLocale: 'fr', names: [{ locale: 'pl', name: 'Mleko krowie' }] }], catalogNameKey);
		expect(resolveItemDisplayName(both, 'Lait', 'pl', catalogNameKey)).toBe('Mleko');
	});
});
