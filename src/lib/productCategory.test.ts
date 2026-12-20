import { describe, expect, it } from 'vitest';
import { detectProductCategory } from './productCategory';
import { getCategoryKey, MANUAL_CATEGORIES } from './categories';
import { setRelatedProductNames } from './relatedProductNames.svelte';

const detect = (name: string, locale = 'pl') => detectProductCategory([{ name, locale }]);

describe('local category detection for catalog products', () => {
	it('puts the baking ingredients, sweeteners, oils and spices of the test list where the app keeps them', () => {
		// Grains, dried fruit and baking additions live in "Przyprawy i dodatki" with the baking pantry.
		for (const name of ['Pszenica łuskana', 'Mak niebieski suchy', 'Rodzynki', 'Kandyzowana skórka pomarańczowa']) expect(detect(name), name).toBe('gewuerze');
		for (const name of ['Cukier', 'Miód', 'Olej roślinny']) expect(detect(name), name).toBe('gewuerze');
		for (const name of ['Sól', 'Pieprz czarny ziarnisty', 'Pieprz czarny mielony', 'Liść laurowy', 'Ziele angielskie', 'Majeranek', 'Goździki', 'Cynamon w laskach']) expect(detect(name), name).toBe('gewuerze');
	});

	it('knows the same products in French, English and German', () => {
		for (const name of ['Blé', 'Raisins secs', 'Sucre', 'Miel', 'Huile végétale', 'Sel fin', 'Poivre noir', 'Laurier', 'Bâtons de cannelle']) expect(detect(name, 'fr'), name).toBe('gewuerze');
		for (const name of ['Poppy seeds', 'Sugar', 'Honey', 'Vegetable oil', 'Salt', 'Bay leaf', 'Cinnamon sticks']) expect(detect(name, 'en'), name).toBe('gewuerze');
		for (const name of ['Weizen', 'Rosinen', 'Zucker', 'Honig', 'Salz', 'Lorbeerblatt', 'Zimtstangen']) expect(detect(name, 'de'), name).toBe('gewuerze');
	});

	it('maps only to existing app categories, tries the other names and returns null when nothing is known', () => {
		const keys = new Set(MANUAL_CATEGORIES.map(category => category.key));
		for (const name of ['Mleko', 'Chleb', 'Pieczarki', 'Serwetki', 'Chocolat au lait']) expect(keys.has(detect(name) ?? 'missing'), name).toBe(true);
		expect(detectProductCategory([{ name: 'XQZ 123', locale: 'pl' }, { name: 'CONC TOM 3X70G', locale: 'fr' }])).toBe('konserven');
		expect(detect('XQZ 123')).toBeNull();
	});

	it('lets the shopping list follow a category the user chose for the catalog product', () => {
		expect(getCategoryKey('Mak niebieski suchy', null, 'pl')).toBe('gewuerze');
		setRelatedProductNames([{ name: 'Mak niebieski suchy', nameLocale: 'pl', names: [{ locale: 'fr', name: 'Pavot bleu' }], category: 'snacks', categorySource: 'manual' }]);
		expect(getCategoryKey('Mak niebieski suchy', null, 'pl')).toBe('snacks');
		expect(getCategoryKey('Pavot bleu', null, 'fr')).toBe('snacks');
		// The item's own choice still wins.
		expect(getCategoryKey('Mak niebieski suchy', 'konserven', 'pl')).toBe('konserven');
		// A detected category only fills in for names the rules do not know.
		setRelatedProductNames([{ name: 'Xqz', names: [], category: 'haushalt', categorySource: 'auto' }, { name: 'Cukier', names: [], category: 'snacks', categorySource: 'auto' }]);
		expect(getCategoryKey('Xqz', null, 'pl')).toBe('haushalt');
		expect(getCategoryKey('Cukier', null, 'pl')).toBe('gewuerze');
		setRelatedProductNames([]);
	});
});
