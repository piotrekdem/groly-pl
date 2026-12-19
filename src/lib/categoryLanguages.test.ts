import { afterEach, describe, expect, it } from 'vitest';
import { getCategoryKey, relatedItemNames, resolveItem } from '#lib/categories';
import { foldedItemName } from '#lib/itemResolver';
import { setRelatedProductNames } from '#lib/relatedProductNames.svelte';

// Each row: the same product in PL, FR, EN and DE, and the category all four share.
type Equivalents = readonly [pl: string, fr: string, en: string, de: string, category: string];

const GROUPS: Record<string, Equivalents[]> = {
	'root vegetables and fresh herbs': [
		['pietruszka korzeń', 'racine de persil', 'parsley root', 'Petersilienwurzel', 'obst'],
		['korzeń pietruszki', 'racines de persil', 'parsley roots', 'Petersilienwurzeln', 'obst'],
		['seler korzeń', 'céleri-rave', 'celeriac', 'Knollensellerie', 'obst'],
		['por', 'poireau', 'leek', 'Lauch', 'obst'],
		['natka pietruszki', 'persil plat', 'fresh parsley', 'Petersilie', 'obst'],
		['pasternak', 'panais', 'parsnip', 'Pastinake', 'obst'],
		['koperek', 'aneth', 'fresh dill', 'frischer Dill', 'obst']
	],
	'preserves, pickles and cold sauces': [
		['zakwas buraczany', 'jus de betterave fermenté', 'beetroot kvass', 'Rote-Bete-Saft fermentiert', 'konserven'],
		['groszek konserwowy', 'petits pois en conserve', 'canned peas', 'Erbsen aus der Dose', 'konserven'],
		['majonez', 'mayonnaise', 'mayonnaise', 'Mayonnaise', 'konserven'],
		['musztarda', 'moutarde', 'mustard', 'Senf', 'konserven'],
		['ogórki kiszone', 'cornichons', 'pickled gherkins', 'Gewürzgurken', 'konserven'],
		['kapusta kiszona', 'choucroute', 'sauerkraut', 'Sauerkraut', 'konserven'],
		['chrzan', 'raifort', 'horseradish', 'Meerrettich', 'konserven']
	],
	'dry goods, dried fruit and flavourings': [
		['pszenica łuskana', 'blé mondé', 'hulled wheat', 'Weizenkörner', 'gewuerze'],
		['mak niebieski', 'graines de pavot', 'poppy seeds', 'Blaumohn', 'gewuerze'],
		['rodzynki', 'raisins secs', 'raisins', 'Rosinen', 'gewuerze'],
		["kandyzowana skórka pomarańczowa", "écorces d'orange confites", 'candied orange peel', 'Orangeat', 'gewuerze'],
		['ekstrakt migdałowy', "extrait d'amande", 'almond extract', 'Mandelextrakt', 'gewuerze'],
		['ekstrakt waniliowy', 'extrait de vanille', 'vanilla extract', 'Vanilleextrakt', 'gewuerze']
	],
	'spices and dried herbs': [
		['liść laurowy', 'laurier', 'bay leaf', 'Lorbeerblatt', 'gewuerze'],
		['ziele angielskie', 'piment de la Jamaïque', 'allspice', 'Piment', 'gewuerze'],
		['majeranek', 'marjolaine', 'marjoram', 'Majoran', 'gewuerze'],
		['goździki', 'clous de girofle', 'cloves', 'Gewürznelken', 'gewuerze'],
		['anyż gwiaździsty', 'badiane', 'star anise', 'Sternanis', 'gewuerze']
	]
};

afterEach(() => setRelatedProductNames([]));

describe.each(Object.entries(GROUPS))('%s in PL, FR, EN and DE', (_group, rows) => {
	it.each(rows.map(([pl, fr, en, de, category]) => ({ pl, fr, en, de, category })))('$pl / $fr / $en / $de -> $category', ({ pl, fr, en, de, category }) => {
		for (const name of [pl, fr, en, de]) expect(getCategoryKey(name), name).toBe(category);
	});
});

describe('universal recognition', () => {
	it('matches text folded with normalizeProductText (no diacritics, no umlauts)', () => {
		expect(foldedItemName('Gewürznelken')).toBe('gewurznelken');
		for (const name of ['Gewurznelken', 'Weizenkorner', 'swieza bazylia', 'lisc laurowy', 'goździki', 'gozdziki', 'anyz gwiazdzisty', 'celeri-rave', 'ble monde', 'ecorces d orange confites']) {
			expect(getCategoryKey(name), name).not.toBe('default');
		}
		expect(getCategoryKey('Gewurznelken')).toBe('gewuerze');
		expect(getCategoryKey('celeri-rave')).toBe('obst');
	});

	it('reads compound names and words in another order', () => {
		expect(getCategoryKey('Korzeń pietruszki 2 szt')).toBe('obst');
		expect(getCategoryKey('Bio Petersilienwurzel')).toBe('obst');
		expect(getCategoryKey('Dijon-Senf')).toBe('konserven');
		expect(getCategoryKey('Feinkost-Gewürzgurken')).toBe('konserven');
		expect(getCategoryKey('Bittermandelaroma')).toBe('gewuerze');
		expect(getCategoryKey('Rum-Aroma')).toBe('gewuerze');
	});

	it('takes the first recognised alternative joined by lub / ou / or / oder', () => {
		expect(resolveItem('majeranek lub tymianek').categoryKey).toBe('gewuerze');
		expect(resolveItem('cokolwiek lub pietruszka korzeń').categoryKey).toBe('obst');
		expect(resolveItem('poireau ou céleri-rave').categoryKey).toBe('obst');
		expect(resolveItem('raisins or sultanas').categoryKey).toBe('gewuerze');
		expect(resolveItem('Senf oder Mayonnaise').categoryKey).toBe('konserven');
		expect(resolveItem('Orangeat oder Zitronat').categoryKey).toBe('gewuerze');
	});

	it('keeps garlic cloves with produce and Persil with household goods', () => {
		expect(getCategoryKey('garlic cloves')).toBe('obst');
		expect(getCategoryKey('ząbki czosnku')).toBe('obst');
		expect(getCategoryKey("gousses d'ail")).toBe('obst');
		expect(getCategoryKey('Knoblauchzehen')).toBe('obst');
		expect(getCategoryKey('Persil')).toBe('haushalt');
		expect(getCategoryKey('Persil Color Gel')).toBe('haushalt');
	});
});

describe('related names of the same product', () => {
	it('uses the local dictionary: a name known in one language gets the category of its translations', () => {
		expect(relatedItemNames('Lait')).toEqual(expect.arrayContaining(['Mleko', 'Milk', 'Milch']));
		// "winogrona" (FR "raisin") is grapes, resolved through the dictionary.
		expect(resolveItem('raisin').categoryKey).toBe('obst');
		expect(resolveItem('fromage').categoryKey).toBe('milch');
		expect(resolveItem('fromage').source).not.toBe('fallback');
	});

	it('uses alternative catalog names from shopping_product_names', () => {
		expect(getCategoryKey('Kutia-Mix Babci')).toBe('default');
		setRelatedProductNames([{ name: 'Kutia-Mix Babci', nameLocale: 'pl', names: [{ locale: 'de', name: 'Weizenkörner gemischt' }] }]);
		expect(getCategoryKey('Kutia-Mix Babci')).toBe('gewuerze');
		expect(getCategoryKey('kutia mix babci')).toBe('gewuerze');
		setRelatedProductNames([]);
		expect(getCategoryKey('Kutia-Mix Babci')).toBe('default');
	});

	it('does not let related names override a name that is recognised itself', () => {
		setRelatedProductNames([{ name: 'Mleko', nameLocale: 'pl', names: [{ locale: 'de', name: 'Senf' }] }]);
		expect(getCategoryKey('Mleko')).toBe('milch');
	});

	it('keeps a manual override above everything', () => {
		expect(resolveItem('poireau', 'gewuerze')).toMatchObject({ categoryKey: 'gewuerze', source: 'override' });
	});
});

describe('language-specific words', () => {
	it('reads French "raisins" as grapes only when the French locale is passed', () => {
		expect(resolveItem('raisins', null, 'fr')).toMatchObject({ categoryKey: 'obst', visualGroup: 'grapes' });
		expect(resolveItem('Raisins blancs', null, 'fr').categoryKey).toBe('obst');
		expect(resolveItem('raisins secs', null, 'fr').categoryKey).toBe('gewuerze');
		expect(resolveItem('Raisins secs bio', null, 'fr').categoryKey).toBe('gewuerze');
		for (const locale of [null, undefined, 'pl', 'en', 'de']) {
			expect(resolveItem('raisins', null, locale).categoryKey, String(locale)).toBe('gewuerze');
		}
		// Other words are not affected by the locale, and an override still wins.
		expect(getCategoryKey('poireau', null, 'fr')).toBe('obst');
		expect(getCategoryKey('raisins', 'snacks', 'fr')).toBe('snacks');
	});
});
