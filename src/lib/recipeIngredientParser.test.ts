import { describe, expect, it } from 'vitest';
import { parseIngredientLine } from '#lib/recipeIngredientParser';

describe('Polish ingredient units', () => {
	it.each([
		['2 szt. jabłka', { amount: '2', unit: 'szt', name: 'jabłka' }],
		['1 opakowanie makaronu', { amount: '1', unit: 'opakowanie', name: 'makaronu' }],
		['1 łyżeczka cukru', { amount: '1', unit: 'łyżeczka', name: 'cukru' }],
		['½ łyżki oliwy', { amount: '½', unit: 'łyżki', name: 'oliwy' }],
		['2 ząbki czosnku', { amount: '2', unit: 'ząbki', name: 'czosnku' }],
		['250 g mąki', { amount: '250', unit: 'g', name: 'mąki' }]
	] as const)('parses %s', (input, expected) => {
		expect(parseIngredientLine(input)).toEqual(expected);
	});
});
