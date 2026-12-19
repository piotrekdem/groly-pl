import { describe, expect, it } from 'vitest';
import { allowedEdits, editDistance, looksAlike } from './fuzzy';

describe('edit distance', () => {
	it('counts insertions, deletions, substitutions and swaps', () => {
		expect(editDistance('CASTORAMOA', 'CASTORAMA')).toBe(1);
		expect(editDistance('POTVRON', 'POIVRON')).toBe(1);
		expect(editDistance('FLOUPACK', 'FLOWPACK')).toBe(1);
		expect(editDistance('ABCD', 'ABDC')).toBe(1);
		expect(editDistance('', 'ABC')).toBe(3);
		expect(editDistance('KITTEN', 'SITTING')).toBe(3);
	});

	it('stops early above the limit', () => {
		expect(editDistance('CARREFOUR', 'INTERMARCHE', 2)).toBe(3);
		expect(editDistance('ABC', 'ABCDEFG', 2)).toBe(3);
	});

	it('allows more edits in longer words only', () => {
		expect(allowedEdits(4)).toBe(0);
		expect(allowedEdits(6)).toBe(1);
		expect(allowedEdits(9)).toBe(2);
		expect(looksAlike('LIDL', 'LIDO')).toBe(false);
		expect(looksAlike('CASTORAMOA', 'CASTORAMA')).toBe(true);
		expect(looksAlike('CARREFOUR', 'CASTORAMA')).toBe(false);
	});
});
