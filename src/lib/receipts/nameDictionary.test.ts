import { describe, expect, it } from 'vitest';
import { allowedNameEdits, dictionaryKey, suggestName, type DictionaryEntry } from './nameDictionary';
import { NEW_PRODUCT, emptyLine, takeSuggestion } from './scanDraft';

const DICTIONARY: DictionaryEntry[] = [
	{ name: 'MAIS JEUNES GRAINS 1/2', productId: 'p-mais' },
	{ name: 'Crevette Amano', productId: 'p-crevette' },
	{ name: 'TOMATE GRAPPE', productId: null, sameStore: true },
	{ name: 'TOMATE GRAPPE', productId: 'p-tomate' },
	{ name: 'SEL', productId: 'p-sel' }
];

describe('local name dictionary', () => {
	it('compares capitals without accents or punctuation', () => {
		expect(dictionaryKey('Crème  fraîche, 30%')).toBe('CREME FRAICHE 30');
		expect(allowedNameEdits(3)).toBe(0);
		expect(allowedNameEdits(13)).toBe(3);
	});

	it('suggests the nearest known name for a misread one', () => {
		expect(suggestName('HAIS JEUNES GRAINS 1/2', DICTIONARY)).toEqual({ name: 'MAIS JEUNES GRAINS 1/2', productId: 'p-mais' });
		expect(suggestName('REVETTE AMANO', DICTIONARY)).toEqual({ name: 'Crevette Amano', productId: 'p-crevette' });
	});

	it('suggests nothing for a known name, a short word or a name too far off', () => {
		expect(suggestName('crevette amano', DICTIONARY)).toBeNull();
		expect(suggestName('SAL', DICTIONARY)).toBeNull();
		expect(suggestName('POIVRON TRICOLORE', DICTIONARY)).toBeNull();
		expect(suggestName('', DICTIONARY)).toBeNull();
	});

	it('prefers a name bought at the same store on a tie', () => {
		expect(suggestName('TOMATE GRAPPF', DICTIONARY)).toEqual({ name: 'TOMATE GRAPPE', productId: null });
		expect(suggestName('TOMATE GRAPPF', DICTIONARY.filter(entry => !entry.sameStore))).toEqual({ name: 'TOMATE GRAPPE', productId: 'p-tomate' });
	});

	it('takes a suggestion with its product only when the line has none chosen', () => {
		const line = { ...emptyLine(), name: 'HAIS', suggestion: { name: 'MAIS', productId: 'p-mais' } };
		takeSuggestion(line);
		expect(line).toMatchObject({ name: 'MAIS', productId: 'p-mais', matchedVia: 'name', suggestion: null });
		const chosen = { ...emptyLine(), name: 'HAIS', productId: 'p-other', suggestion: { name: 'MAIS', productId: 'p-mais' } };
		takeSuggestion(chosen);
		expect(chosen).toMatchObject({ name: 'MAIS', productId: 'p-other' });
		expect(emptyLine().productId).toBe(NEW_PRODUCT);
	});
});
