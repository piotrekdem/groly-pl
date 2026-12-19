import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RECIPE_SOURCE_LOCALES, RECOMMENDED_RECIPE_SOURCES, recipeSourceHost, recipeSourceLocale, recommendedRecipeSources, validateRecipeSource } from './recipeSources';

describe('recommended recipe sites', () => {
	it('has at least three https sites for each of the four languages, with unique ids', () => {
		for (const locale of RECIPE_SOURCE_LOCALES) {
			const sites = recommendedRecipeSources(locale);
			expect(sites.length, locale).toBeGreaterThanOrEqual(3);
			for (const site of sites) expect(new URL(site.url).protocol).toBe('https:');
		}
		expect(new Set(RECOMMENDED_RECIPE_SOURCES.map(site => site.id)).size).toBe(RECOMMENDED_RECIPE_SOURCES.length);
	});

	it('filters by the app language and lists all four with the app language first', () => {
		expect(recipeSourceLocale('fr-FR')).toBe('fr');
		expect(recipeSourceLocale('es')).toBe('en');
		expect(recipeSourceLocale(null)).toBe('en');
		expect(recommendedRecipeSources('de').every(site => site.locale === 'de')).toBe(true);
		const all = recommendedRecipeSources('all', 'pl');
		expect(all).toHaveLength(RECOMMENDED_RECIPE_SOURCES.length);
		expect(all.slice(0, 4).every(site => site.locale === 'pl')).toBe(true);
	});

	it('shows hosts without www', () => {
		expect(recipeSourceHost('https://www.marmiton.org/')).toBe('marmiton.org');
	});
});

describe('own recipe sites', () => {
	it('accepts a named http(s) site in one of the four languages', () => {
		expect(validateRecipeSource({ name: '  Moja   strona ', url: 'https://example.invalid/przepisy', locale: 'pl' }))
			.toEqual({ ok: true, value: { name: 'Moja strona', url: 'https://example.invalid/przepisy', locale: 'pl' } });
	});

	it('names the wrong field', () => {
		expect(validateRecipeSource({ name: '', url: 'https://example.invalid', locale: 'pl' })).toEqual({ ok: false, field: 'name' });
		expect(validateRecipeSource({ name: 'x'.repeat(81), url: 'https://example.invalid', locale: 'pl' })).toEqual({ ok: false, field: 'name' });
		for (const url of ['javascript:alert(1)', 'ftp://example.invalid', 'https://user:pw@example.invalid', 'https://localhost', 'not a url', `https://example.invalid/${'a'.repeat(500)}`]) {
			expect(validateRecipeSource({ name: 'A', url, locale: 'pl' }), url).toEqual({ ok: false, field: 'url' });
		}
		expect(validateRecipeSource({ name: 'A', url: 'https://example.invalid', locale: 'es' })).toEqual({ ok: false, field: 'locale' });
		expect(validateRecipeSource(null)).toEqual({ ok: false, field: 'name' });
	});
});

describe('no external fonts', () => {
	it('loads no font or style sheet from another host', () => {
		for (const file of ['../app.html', '../app.css', './server/security.ts', './server/iconInstallPage.ts', '../../static/install.css']) {
			const text = readFileSync(new URL(file, import.meta.url), 'utf8');
			expect(text, file).not.toMatch(/fonts\.(?:googleapis|gstatic)\.com/);
		}
	});
});
