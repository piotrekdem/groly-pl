import { describe, expect, it } from 'vitest';
import { polishPlural } from './plurals';

describe('Polish plural categories', () => {
	it.each([
		[1, 'one'],
		[2, 'few'],
		[4, 'few'],
		[5, 'many'],
		[12, 'many'],
		[14, 'many'],
		[22, 'few'],
		[1.5, 'many'],
		[-2, 'few']
	] as const)('classifies %s as %s', (count, expected) => {
		expect(polishPlural(count)).toBe(expected);
	});
});
