import { describe, expect, it } from 'vitest';
import { findExactCatalogProduct, normalizeShoppingProductName, parseShoppingInput, parseShoppingVoiceList } from './shoppingVoiceParser';

const voice = (input: string, catalogNames: string[] = []) => parseShoppingInput(input, { source: 'voice', catalogNames });
const typed = (input: string, catalogNames: string[] = []) => parseShoppingInput(input, { source: 'typed', catalogNames });
const item = (name: string, quantityInfo = '') => ({ name, quantityInfo });

describe('voice input', () => {
	it.each([
		['PL natural phrase', 'Kup mleko dwa kartony, makaron dwa opakowania, ziemniaki 5 kilo', [
			item('mleko', '2 karton'), item('makaron', '2 opak.'), item('ziemniaki', '5 kg')
		]],
		['FR natural phrase', 'Achete deux cartons de lait, trois paquets de pâtes et un kilo de pommes de terre', [
			item('lait', '2 karton'), item('pâtes', '3 opak.'), item('pommes de terre', '1 kg')
		]],
		['EN natural phrase', 'Buy two cartons of milk, three packs of pasta and one kilo of potatoes', [
			item('milk', '2 karton'), item('pasta', '3 opak.'), item('potatoes', '1 kg')
		]],
		['DE natural phrase', 'Kauf zwei Kartons Milch, drei Packungen Nudeln und ein Kilo Kartoffeln', [
			item('Milch', '2 karton'), item('Nudeln', '3 opak.'), item('Kartoffeln', '1 kg')
		]]
	])('%s', (_label, input, expected) => {
		expect(voice(input)).toEqual(expected);
	});

	it('parses the real Polish dictation without commas between the first items', () => {
		expect(voice('dwa mleka 5 kg ziemniaków makaron, ciastka, woda mineralna, napoje, dwa mleka, pięć bułek')).toEqual([
			item('mleko', '2 szt.'),
			item('ziemniaki', '5 kg'),
			item('makaron'),
			item('ciastka'),
			item('woda mineralna'),
			item('napoje'),
			item('mleko', '2 szt.'),
			item('bułki', '5 szt.')
		]);
	});

	it('parses standalone spoken units as one unit', () => {
		expect(voice('kilogram mielonego')).toEqual([item('mielone', '1 kg')]);
		expect(voice('kilogram mielonego, litr wody, karton mleka, kostka masła')).toEqual([
			item('mielone', '1 kg'), item('woda', '1 l'), item('mleko', '1 karton'), item('masło', '1 kostka')
		]);
	});

	it('assigns a quantity at the end of a phrase to that phrase', () => {
		expect(voice('ziemniaki 5 kilo; mleko 1,5 litra')).toEqual([item('ziemniaki', '5 kg'), item('mleko', '1.5 l')]);
		expect(voice('mleko 2 l, jajka 10')).toEqual([item('mleko', '2 l'), item('jajka', '10 szt.')]);
		expect(voice('chleb 5 kilo ziemniaków')).toEqual([item('chleb'), item('ziemniaki', '5 kg')]);
	});

	it.each([
		['pół kilo mąki', [item('mąka', '0.5 kg')]],
		['półtora litra mleka', [item('mleko', '1.5 l')]],
		['dwa i pół kilo ziemniaków', [item('ziemniaki', '2.5 kg')]],
		['dwadzieścia jajek', [item('jajka', '20 szt.')]],
		['dwadzieścia pięć dag szynki', [item('szynka', '25 dag')]],
		['dwanaście bułek', [item('bułki', '12 szt.')]],
		['deux kilos et demi de pommes', [item('pommes', '2.5 kg')]],
		['vingt-cinq œufs', [item('œufs', '25 szt.')]],
		['vingt et un yaourts', [item('yaourts', '21 szt.')]],
		['douze œufs', [item('œufs', '12 szt.')]],
		['half a kilo of cheese', [item('cheese', '0.5 kg')]],
		['a kilo and a half of apples', [item('apples', '1.5 kg')]],
		['twenty five eggs', [item('eggs', '25 szt.')]],
		['twelve eggs', [item('eggs', '12 szt.')]],
		['zweieinhalb Kilo Kartoffeln', [item('Kartoffeln', '2.5 kg')]],
		['anderthalb Liter Milch', [item('Milch', '1.5 l')]],
		['fünfundzwanzig Eier', [item('Eier', '25 szt.')]],
		['zwölf Eier', [item('Eier', '12 szt.')]]
	])('understands fractions and numbers above ten: %s', (input, expected) => {
		expect(voice(input)).toEqual(expected);
	});

	it('splits at spoken conjunctions', () => {
		expect(voice('jabłka oraz chleb i ser')).toEqual([item('jabłka'), item('chleb'), item('ser')]);
		expect(voice('peanut butter and jam')).toEqual([item('peanut butter'), item('jam')]);
	});

	it('keeps a catalog name with a conjunction together', () => {
		expect(voice('sól i pieprz, mleko', ['Sól i pieprz'])).toEqual([item('sól i pieprz'), item('mleko')]);
	});

	it('does not split adjectives or prepositional phrases from their product', () => {
		expect(voice('świeże mleko')).toEqual([item('świeże mleko')]);
		expect(voice('ciastka z czekoladą')).toEqual([item('ciastka z czekoladą')]);
		expect(voice('dwie butelki wody')).toEqual([item('woda', '2 butelka')]);
	});

	it('keeps compact brand names', () => {
		expect(voice('7up, 3Bit')).toEqual([item('7up'), item('3Bit')]);
	});

	it('keeps parseShoppingVoiceList as the voice entry point', () => {
		expect(parseShoppingVoiceList('dwa mleka')).toEqual([item('mleko', '2 szt.')]);
	});

	it('returns an empty list for empty input', () => {
		expect(voice('  ')).toEqual([]);
		expect(typed('  ')).toEqual([]);
	});
});

describe('typed input', () => {
	it.each([
		['Sól i pieprz', ['Sól i pieprz']],
		['Fish and chips', ['Fish and chips']],
		['Salz und Pfeffer', ['Salz und Pfeffer']],
		['Sel et poivre', ['Sel et poivre']]
	])('keeps "%s" as one item when that product is in the catalog', (input, catalog) => {
		expect(typed(input, catalog)).toEqual([item(input)]);
	});

	it('splits at conjunctions when the phrase is not a catalog product', () => {
		expect(typed('Sól i pieprz')).toEqual([item('Sól'), item('pieprz')]);
		expect(typed('Fish and chips', ['Fish'])).toEqual([item('Fish'), item('chips')]);
		expect(typed('Brot und Butter')).toEqual([item('Brot'), item('Butter')]);
		expect(typed('Pain et beurre, mleko oraz chleb')).toEqual([item('Pain'), item('beurre'), item('mleko'), item('chleb')]);
	});

	it('keeps a catalog phrase together inside a longer pasted list', () => {
		expect(typed('2 kg ziemniaków, Sól i pieprz, ser i szynka', ['sól i pieprz'])).toEqual([
			item('ziemniaków', '2 kg'), item('Sól i pieprz'), item('ser'), item('szynka')
		]);
	});

	it('splits at commas, semicolons and new lines', () => {
		expect(typed('mleko; chleb\nmasło')).toEqual([item('mleko'), item('chleb'), item('masło')]);
	});

	it('splits before a quantity with a unit in the middle of a phrase', () => {
		expect(typed('mleko 2 l jajka')).toEqual([item('mleko'), item('jajka', '2 l')]);
		expect(typed('chleb 0,5 kg sera')).toEqual([item('chleb'), item('sera', '0.5 kg')]);
	});

	it('reads digit quantities before or after the name', () => {
		expect(typed('2 l mleka')).toEqual([item('mleka', '2 l')]);
		expect(typed('Mąka 1,5 kg, cukier')).toEqual([item('Mąka', '1.5 kg'), item('cukier')]);
		expect(typed('0,35 kg sera')).toEqual([item('sera', '0.35 kg')]);
	});

	it('does not interpret number words or bare numbers after a name', () => {
		expect(typed('dwa mleka')).toEqual([item('dwa mleka')]);
		expect(typed('Pampers 4')).toEqual([item('Pampers 4')]);
		expect(typed('Pampers 4 Maxi')).toEqual([item('Pampers 4 Maxi')]);
		expect(typed('Piec chleba')).toEqual([item('Piec chleba')]);
		expect(typed('7up')).toEqual([item('7up')]);
	});
});

describe('catalog matching', () => {
	const products = [{ id: '1', name: 'Mleko kokosowe' }, { id: '2', name: 'Woda mineralna' }, { id: '3', name: 'Bułki' }];

	it('never matches by prefix', () => {
		expect(findExactCatalogProduct('mleko', products)).toBeNull();
		expect(findExactCatalogProduct('woda', products)).toBeNull();
	});

	it('matches the same name regardless of case, diacritics, inflection and word order', () => {
		expect(findExactCatalogProduct('MLEKO KOKOSOWE', products)?.id).toBe('1');
		expect(findExactCatalogProduct('mineralna woda', products)?.id).toBe('2');
		expect(findExactCatalogProduct('bułek', products)?.id).toBe('3');
	});

	it('returns null for empty names', () => {
		expect(findExactCatalogProduct(' ', products)).toBeNull();
	});
});

describe('normalizeShoppingProductName', () => {
	it('normalizes Polish catalog forms to searchable stems', () => {
		expect(normalizeShoppingProductName('masła')).toBe('maslo');
		expect(normalizeShoppingProductName('mleka')).toBe('mleko');
		expect(normalizeShoppingProductName('bułek')).toBe('bulki');
		expect(normalizeShoppingProductName('chleby')).toBe('chleb');
		expect(normalizeShoppingProductName('ziemniaków')).toBe('ziemniaki');
		expect(normalizeShoppingProductName('jajek')).toBe('jajka');
	});
});

describe('alternative product names (PL/FR/EN/DE)', () => {
	const products = [{
		id: '1', name: 'Mleko', displayName: 'Lait',
		names: [{ locale: 'fr', name: 'Lait' }, { locale: 'en', name: 'Milk' }, { locale: 'de', name: 'Milch' }]
	}, { id: '2', name: 'Sól i pieprz', names: [{ locale: 'fr', name: 'Sel et poivre' }] }];

	it('matches a product by any of its language names, never by prefix', () => {
		expect(findExactCatalogProduct('milch', products)?.id).toBe('1');
		expect(findExactCatalogProduct('LAIT', products)?.id).toBe('1');
		expect(findExactCatalogProduct('mleka', products)?.id).toBe('1');
		expect(findExactCatalogProduct('lait de coco', products)).toBeNull();
	});

	it('keeps an alternative catalog name together when typed or spoken', () => {
		const catalogNames = products.flatMap(product => [product.name, ...product.names.map(alt => alt.name)]);
		expect(typed('sel et poivre', catalogNames)).toEqual([item('sel et poivre')]);
		expect(findExactCatalogProduct('sel et poivre', products)?.id).toBe('2');
	});
});

describe('dictated list without commas', () => {
	it('reads butter variants by the block, bread, baguettes and potatoes', () => {
		expect(voice('masło kostka zwykła kostka solonego chleb trzy bagietki 5 kg ziemniaków')).toEqual([
			item('masło zwykłe', '1 kostka'),
			item('masło solone', '1 kostka'),
			item('chleb'),
			item('bagietki', '3 szt.'),
			item('ziemniaki', '5 kg')
		]);
	});

	it('does not borrow the previous product when the unit names its own', () => {
		expect(voice('mleko kostka masła')).toEqual([item('mleko'), item('masło', '1 kostka')]);
		expect(voice('kostka masła')).toEqual([item('masło', '1 kostka')]);
	});
});
