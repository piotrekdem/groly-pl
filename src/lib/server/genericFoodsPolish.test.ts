import { describe, expect, it } from 'vitest';
import { GENERIC_FOODS } from './genericFoodsSeed';
import { POLISH_GENERIC_FOODS } from './genericFoodsPolish';

describe('Polish nutrition catalogue', () => {
	it('provides a Polish display name for every seeded generic food', () => {
		for (const food of GENERIC_FOODS) {
			const localized = POLISH_GENERIC_FOODS[food.id];
			if (!localized) throw new Error(`Missing Polish name for ${food.id}`);
			expect(localized.split('|')[0].trim().length).toBeGreaterThan(0);
		}
		expect(Object.keys(POLISH_GENERIC_FOODS)).toHaveLength(GENERIC_FOODS.length);
	});

	it.each([
		['apple-raw', 'Jabłko|jabłka,jabłek'],
		['milk-15', 'Mleko 1,5%|mleko półtłuste,mleko'],
		['quark-low', 'Twaróg chudy|chudy twaróg,ser twarogowy chudy'],
		['salmon-raw', 'Łosoś surowy|łosoś,łososia'],
		['oats-raw', 'Płatki owsiane|owsianka,owies']
	])('includes useful Polish search terms for %s', (id, expected) => {
		expect(POLISH_GENERIC_FOODS[id]).toBe(expected);
	});
});
