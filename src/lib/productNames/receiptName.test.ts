import { describe, expect, it } from 'vitest';
import { receiptSearchName } from './receiptName';
import { genericProductNames } from './translate';

describe('receipt names for the product search', () => {
	it('drops sizes, multipliers and till suffixes, never the printed name itself', () => {
		expect(receiptSearchName('POIVRON TRICOLORE FLOWPACK')).toBe('POIVRON TRICOLORE');
		expect(receiptSearchName('MAIS JEUNES GRAINS 1/2')).toBe('MAIS JEUNES GRAINS');
		expect(receiptSearchName('YAOURT NATURE 4X125G')).toBe('YAOURT NATURE');
		expect(receiptSearchName('MERGUEZ TRAD PAV2 CDG')).toBe('MERGUEZ');
		expect(receiptSearchName('EAU MINERALE 1,5L')).toBe('EAU MINERALE');
		expect(receiptSearchName('LAIT 500ML')).toBe('LAIT');
		// Nothing left: the name as printed.
		expect(receiptSearchName('500G')).toBe('500G');
	});

	it('finds the generic product of a receipt name in all four languages', () => {
		const generic = (name: string, locale: 'pl' | 'fr' | 'en' | 'de' = 'fr') => genericProductNames(receiptSearchName(name), locale);
		expect(generic('TOMATE GRAPPE')).toMatchObject({ pl: 'Pomidory', fr: 'Tomates', de: 'Tomaten' });
		expect(generic('CHAMPIGNON DE PARIS')).toMatchObject({ pl: 'Pieczarki', fr: 'Champignons' });
		expect(generic('AROME VANILLE')).toMatchObject({ pl: 'Aromat waniliowy', fr: 'Arôme vanille', de: 'Vanillearoma' });
		expect(generic('POIVRON TRICOLORE FLOWPACK')).toMatchObject({ pl: 'Papryka', fr: 'Poivron' });
		expect(generic('MAIS JEUNES GRAINS 1/2')).toMatchObject({ pl: 'Kukurydza konserwowa', fr: 'Maïs doux' });
		// The head noun: at the end of an English or German name.
		expect(generic('BIO VOLLMILCH', 'de')).toMatchObject({ pl: 'Mleko pełne', de: 'Vollmilch' });
		// Milk in "chocolate with milk" is not the product.
		expect(generic('CHOCOLAT AU LAIT')?.pl).not.toBe('Mleko');
		expect(generic('XYZ 123')).toBeNull();
	});
});
