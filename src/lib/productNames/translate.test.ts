import { describe, expect, it } from 'vitest';
import { ADJECTIVES, NOUNS, PRODUCT_NAME_LOCALES } from './dictionary';
import { automaticProductNames, detectProductNameLocale, DICTIONARY_DUPLICATES, translateProductName } from './translate';

const rows = (table: string) => table.split('\n').map(line => line.trim()).filter(Boolean);

describe('product name dictionary', () => {
	it('has a form for every language on every line', () => {
		for (const line of [...rows(NOUNS), ...rows(ADJECTIVES)]) {
			const parts = line.split('|').map(part => part.trim());
			expect(parts, line).toHaveLength(PRODUCT_NAME_LOCALES.length);
			for (const part of parts) expect(part.length, line).toBeGreaterThan(0);
		}
	});

	it('gives a gender to every noun where the language needs it', () => {
		for (const line of rows(NOUNS)) {
			const [pl, fr, , de] = line.split('|').map(part => part.trim().split(',')[0]);
			expect(pl, line).toMatch(/:(?:m|f|n|p)$/);
			expect(fr, line).toMatch(/:(?:m|f|mp|fp)$/);
			expect(de, line).toMatch(/:(?:m|f|n|p)$/);
		}
	});

	it('does not claim one word for two different entries of a language', () => {
		expect(DICTIONARY_DUPLICATES).toEqual([]);
	});
});

describe('translateProductName', () => {
	it('translates single products in every direction', () => {
		expect(translateProductName('Mleko', 'pl', 'fr')).toBe('Lait');
		expect(translateProductName('Mleko', 'pl', 'en')).toBe('Milk');
		expect(translateProductName('Mleko', 'pl', 'de')).toBe('Milch');
		expect(translateProductName('Milch', 'de', 'pl')).toBe('Mleko');
		expect(translateProductName('Lait d\'avoine', 'fr', 'de')).toBe('Hafermilch');
		expect(translateProductName('peanut butter', 'en', 'pl')).toBe('masło orzechowe');
	});

	it('prefers fixed phrases over word-by-word translation', () => {
		expect(translateProductName('Jogurt grecki', 'pl', 'en')).toBe('Greek yogurt');
		expect(translateProductName('Ser żółty', 'pl', 'de')).toBe('Schnittkäse');
		expect(translateProductName('Chleb pełnoziarnisty', 'pl', 'de')).toBe('Vollkornbrot');
	});

	it('inflects adjectives and uses the word order of the target language', () => {
		expect(translateProductName('Mleko świeże', 'pl', 'de')).toBe('Frische Milch');
		expect(translateProductName('Mleko świeże', 'pl', 'en')).toBe('Fresh milk');
		expect(translateProductName('Fresh strawberries', 'en', 'fr')).toBe('Fraises fraîches');
		expect(translateProductName('Kawa mielona', 'pl', 'fr')).toBe('Café moulu');
		expect(translateProductName('Kawa mielona', 'pl', 'de')).toBe('Gemahlener Kaffee');
		expect(translateProductName('Frisches Brot', 'de', 'pl')).toBe('Chleb świeży');
	});

	it('keeps numbers, sizes and percentages unchanged', () => {
		expect(translateProductName('Mleko 3,2% 1 l', 'pl', 'en')).toBe('Milk 3,2% 1 l');
		expect(translateProductName('Kawa mielona 500g', 'pl', 'en')).toBe('Ground coffee 500g');
	});

	it('returns null for unknown words, several products or the same language', () => {
		expect(translateProductName('Mleko Łaciate', 'pl', 'en')).toBeNull();
		expect(translateProductName('Sól i pieprz', 'pl', 'en')).toBeNull();
		expect(translateProductName('świeże', 'pl', 'en')).toBeNull();
		expect(translateProductName('Mleko', 'pl', 'pl')).toBeNull();
	});

	it('keeps lowercase input lowercase', () => {
		expect(translateProductName('mleko', 'pl', 'en')).toBe('milk');
	});
});

describe('detectProductNameLocale', () => {
	it('recognises the language from the dictionary', () => {
		expect(detectProductNameLocale('Mleko', 'en')).toBe('pl');
		expect(detectProductNameLocale('Lait entier', 'pl')).toBe('fr');
		expect(detectProductNameLocale('Vollmilch', 'pl')).toBe('de');
	});

	it('uses the fallback for unknown or ambiguous names', () => {
		expect(detectProductNameLocale('Mleko Łaciate', 'fr')).toBe('fr');
		// "Ketchup" is the same word in several languages.
		expect(detectProductNameLocale('Ketchup', 'de')).toBe('de');
	});
});

describe('automaticProductNames', () => {
	it('fills the other three languages and skips names equal to the base name', () => {
		expect(automaticProductNames('Masło', 'pl')).toEqual({ fr: 'Beurre', en: 'Butter', de: 'Butter' });
		expect(automaticProductNames('Ketchup', 'en')).toEqual({});
		expect(automaticProductNames('Mleko Łaciate', 'pl')).toEqual({});
	});
});
