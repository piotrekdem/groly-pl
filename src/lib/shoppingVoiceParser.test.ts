import { describe, expect, it } from 'vitest';
import { normalizeShoppingProductName, parseShoppingVoiceList } from './shoppingVoiceParser';

describe('parseShoppingVoiceList', () => {
	it.each([
		['PL natural phrase', 'Kup mleko dwa kartony, makaron dwa opakowania, ziemniaki 5 kilo', [
			{ name: 'mleko', quantityInfo: '2 karton' },
			{ name: 'makaron', quantityInfo: '2 opak.' },
			{ name: 'ziemniaki', quantityInfo: '5 kg' }
		]],
		['FR natural phrase', 'Achete deux cartons de lait, trois paquets de pâtes et un kilo de pommes de terre', [
			{ name: 'lait', quantityInfo: '2 karton' },
			{ name: 'pâtes', quantityInfo: '3 opak.' },
			{ name: 'pommes de terre', quantityInfo: '1 kg' }
		]],
		['EN natural phrase', 'Buy two cartons of milk, three packs of pasta and one kilo of potatoes', [
			{ name: 'milk', quantityInfo: '2 karton' },
			{ name: 'pasta', quantityInfo: '3 opak.' },
			{ name: 'potatoes', quantityInfo: '1 kg' }
		]],
		['DE natural phrase', 'Kauf zwei Kartons Milch, drei Packungen Nudeln und ein Kilo Kartoffeln', [
			{ name: 'Milch', quantityInfo: '2 karton' },
			{ name: 'Nudeln', quantityInfo: '3 opak.' },
			{ name: 'Kartoffeln', quantityInfo: '1 kg' }
		]]
	])('%s', (_label, input, expected) => {
		expect(parseShoppingVoiceList(input)).toEqual(expected);
	});

	it('supports numeric and decimal quantities and suffix order', () => {
		expect(parseShoppingVoiceList('ziemniaki 5 kilo; mleko 1,5 litra')).toEqual([
			{ name: 'ziemniaki', quantityInfo: '5 kg' },
			{ name: 'mleko', quantityInfo: '1.5 l' }
		]);
	});

	it('supports one item with a spoken quantity', () => {
		expect(parseShoppingVoiceList('dwie butelki wody')).toEqual([
			{ name: 'wody', quantityInfo: '2 butelka' }
		]);
	});

	it('supports standalone item names and conjunction separators', () => {
		expect(parseShoppingVoiceList('jabłka oraz chleb i ser')).toEqual([
			{ name: 'jabłka', quantityInfo: '' },
			{ name: 'chleb', quantityInfo: '' },
			{ name: 'ser', quantityInfo: '' }
		]);
	});

	it('parses the complete Polish voice regression phrase', () => {
		expect(parseShoppingVoiceList('dwa mleka 5 kg ziemniaków makaron, ciastka, woda mineralna, napoje, dwa mleka, pięć bułek')).toEqual([
			{ name: 'mleka', quantityInfo: '2 szt.' },
			{ name: 'ziemniaków makaron', quantityInfo: '5 kg' },
			{ name: 'ciastka', quantityInfo: '' },
			{ name: 'woda mineralna', quantityInfo: '' },
			{ name: 'napoje', quantityInfo: '' },
			{ name: 'mleka', quantityInfo: '2 szt.' },
			{ name: 'bułek', quantityInfo: '5 szt.' }
		]);
	});
	it('normalizes Polish inflections and protects compact brand names', async () => {
		const { normalizeShoppingProductName } = await import('./shoppingVoiceParser');
		expect(normalizeShoppingProductName('mleka')).toBe('mleko');
		expect(normalizeShoppingProductName('ziemniaków')).toBe('ziemniaki');
		expect(normalizeShoppingProductName('bułek')).toBe('bulki');
		expect(parseShoppingVoiceList('7up, 3Bit')).toEqual([{ name: '7up', quantityInfo: '' }, { name: '3Bit', quantityInfo: '' }]);
	});
	it('parses standalone spoken units as one unit', () => {
		expect(parseShoppingVoiceList('kilogram mielonego, litr wody, karton mleka, kostka masła')).toEqual([
			{ name: 'mielonego', quantityInfo: '1 kg' },
			{ name: 'wody', quantityInfo: '1 l' },
			{ name: 'mleka', quantityInfo: '1 karton' },
			{ name: 'masła', quantityInfo: '1 kostka' }
		]);
	});
	it('normalizes Polish catalog forms to searchable stems', () => {
		expect(normalizeShoppingProductName('masła')).toBe('maslo');
		expect(normalizeShoppingProductName('mleka')).toBe('mleko');
		expect(normalizeShoppingProductName('bułek')).toBe('bulki');
		expect(normalizeShoppingProductName('chleby')).toBe('chleb');
		expect(normalizeShoppingProductName('ziemniaków')).toBe('ziemniaki');
		expect(normalizeShoppingProductName('jajek')).toBe('jajka');
	});
	it('returns an empty list for empty input', () => {
		expect(parseShoppingVoiceList('  ')).toEqual([]);
	});
});
