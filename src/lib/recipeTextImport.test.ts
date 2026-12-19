import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { minutesIn, parseRecipeText } from './recipeTextImport';
import { parseIngredientLine } from './recipeIngredientParser';
import { amountValue, readableQuantity, scaleAmount, unitInfo } from './recipeQuantities';

const fixture = (name: string) => readFileSync(new URL(`./server/fixtures/recipes/${name}`, import.meta.url), 'utf8');
const rows = (recipe: ReturnType<typeof parseRecipeText>) => recipe!.ingredients.map(item => [item.amount, item.unit, item.name]);

describe('ingredient lines in four languages', () => {
	it.each([
		['200 g de farine', { amount: '200', unit: 'g', name: 'farine' }],
		["2 c. à soupe d'huile d'olive", { amount: '2', unit: 'c. à soupe', name: "huile d'olive" }],
		['1 cuillère à café de muscade', { amount: '1', unit: 'c. à café', name: 'muscade' }],
		['1 pincée de sel', { amount: '1', unit: 'pincée', name: 'sel' }],
		['3 gousses d’ail', { amount: '3', unit: 'gousses', name: 'ail' }],
		['1 1/2 cups of flour', { amount: '1 1/2', unit: 'cups', name: 'flour' }],
		['2 tbsp sugar', { amount: '2', unit: 'tbsp', name: 'sugar' }],
		['3 Zehen Knoblauch', { amount: '3', unit: 'Zehen', name: 'Knoblauch' }],
		['½ łyżeczki soli', { amount: '½', unit: 'łyżeczki', name: 'soli' }],
		['2 jajka', { amount: '2', unit: '', name: 'jajka' }]
	] as const)('%s', (line, expected) => {
		expect(parseIngredientLine(line)).toEqual(expected);
	});
});

describe('quantities', () => {
	it('reads fractions, decimals and ranges (upper end)', () => {
		expect(amountValue('1 1/2')).toBe(1.5);
		expect(amountValue('½')).toBe(0.5);
		expect(amountValue('1½')).toBe(1.5);
		expect(amountValue('1,5')).toBe(1.5);
		expect(amountValue('2-3')).toBe(3);
		expect(amountValue('do smaku')).toBeNull();
	});

	it('brings kg/g, l/ml and pieces to one base unit', () => {
		expect(unitInfo('kg')).toEqual({ kind: 'mass', base: 'g', factor: 1000 });
		expect(unitInfo('dag')).toEqual({ kind: 'mass', base: 'g', factor: 10 });
		expect(unitInfo('cl')).toEqual({ kind: 'volume', base: 'ml', factor: 10 });
		expect(unitInfo('szt.')).toEqual({ kind: 'count', base: 'pcs', factor: 1 });
		expect(unitInfo('')).toEqual({ kind: 'count', base: 'pcs', factor: 1 });
		expect(unitInfo('EL')).toEqual({ kind: 'other', base: 'el', factor: 1 });
		expect(readableQuantity(1500, 'g')).toEqual({ amount: 1.5, unit: 'kg' });
		expect(readableQuantity(750, 'ml')).toEqual({ amount: 750, unit: 'ml' });
		expect(scaleAmount('3', 0.5)).toBe('1.5');
		expect(scaleAmount('do smaku', 2)).toBe('do smaku');
	});

	it('reads times', () => {
		expect(minutesIn('1 h 10 min')).toBe(70);
		expect(minutesIn('1 godz. 20 min')).toBe(80);
		expect(minutesIn('45 minutes')).toBe(45);
		expect(minutesIn('soon')).toBeNull();
	});
});

describe('pasted recipe text', () => {
	it('reads an English recipe with servings, times, a list and numbered steps', () => {
		const recipe = parseRecipeText(fixture('en-text.txt'));
		expect(recipe).toMatchObject({ title: 'Simple pancakes', description: 'Fluffy breakfast pancakes made with pantry staples.', servings: 2, prepTime: 5, cookTime: 15 });
		expect(rows(recipe)).toEqual([['1 1/2', 'cups', 'flour'], ['2', 'tbsp', 'sugar'], ['1', 'cup', 'milk'], ['1', null, 'egg'], [null, null, 'a pinch of salt']]);
		expect(recipe!.steps.map(step => step.text)).toEqual([
			'Whisk the dry ingredients together.', 'Add the milk and the egg and stir until smooth.', 'Cook small pancakes in a hot pan for 2 minutes on each side.'
		]);
	});

	it('reads a Polish recipe with "Krok 1:" steps', () => {
		const recipe = parseRecipeText(fixture('pl-text.txt'));
		expect(recipe).toMatchObject({ title: 'Placki ziemniaczane', servings: 4 });
		expect(rows(recipe)).toEqual([['1', 'kg', 'ziemniaków'], ['1', null, 'cebula'], ['2', null, 'jajka'], ['3', 'łyżki', 'mąki'], ['½', 'łyżeczki', 'soli']]);
		expect(recipe!.steps[0]).toEqual({ stepNumber: 1, text: 'Ziemniaki i cebulę zetrzyj na tarce.' });
		expect(recipe!.steps).toHaveLength(3);
	});

	it('reads text without headings: quantities first, then sentences', () => {
		const recipe = parseRecipeText('Owsianka\n50 g płatków owsianych\n250 ml mleka\nZagotuj mleko z płatkami i gotuj 5 minut.');
		expect(rows(recipe)).toEqual([['50', 'g', 'płatków owsianych'], ['250', 'ml', 'mleka']]);
		expect(recipe!.steps.map(step => step.text)).toEqual(['Zagotuj mleko z płatkami i gotuj 5 minut.']);
	});

	it('returns nothing for text that is not a recipe', () => {
		expect(parseRecipeText('')).toBeNull();
		expect(parseRecipeText('Dzień dobry, to jest zwykła wiadomość bez przepisu.')).toBeNull();
	});
});
