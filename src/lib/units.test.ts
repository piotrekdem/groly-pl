import { describe, expect, it } from 'vitest';
import { displayUnit, shortUnit } from './units';

describe('localized supplement units', () => {
	it.each([
		['Kapsel', 'gélule'],
		['Tablette', 'comprimé'],
		['Stück', 'pièce'],
		['Portion', 'portion']
	])('translates %s into French', (unit, expected) => {
		expect(displayUnit(unit, 'fr')).toBe(expected);
	});

	it('keeps metric symbols unchanged in French', () => {
		expect(displayUnit('g', 'fr')).toBe('g');
		expect(displayUnit('ml', 'fr')).toBe('ml');
	});

	it('uses French compact labels for narrow layouts', () => {
		expect(shortUnit('Kapsel', 'fr')).toBe('gél.');
		expect(shortUnit('Tablette', 'fr')).toBe('compr.');
		expect(shortUnit('Stück', 'fr')).toBe('pce');
		expect(shortUnit('Portion', 'fr')).toBe('port.');
		expect(shortUnit('g', 'fr')).toBe('g');
		expect(shortUnit('ml', 'fr')).toBe('ml');
	});

	it('preserves existing German, English and Polish translations', () => {
		expect(displayUnit('Kapsel', 'de')).toBe('Kapsel');
		expect(displayUnit('Kapsel', 'en')).toBe('Capsule');
		expect(displayUnit('Kapsel', 'pl')).toBe('kapsułka');
	});
});
