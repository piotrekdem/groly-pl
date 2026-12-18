import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHOPPING_ERROR_CODES, shoppingErrorText } from './shoppingErrors';

const locales = ['pl', 'fr', 'en', 'de'] as const;
const messages = Object.fromEntries(locales.map(locale => [locale, JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as Record<string, string>]));

describe('shopping error codes', () => {
	it.each(locales)('every code has a %s translation', locale => {
		for (const code of [...SHOPPING_ERROR_CODES, 'generic']) {
			expect(messages[locale][`shopping_error_${code}`], `${locale}: shopping_error_${code}`).toBeTruthy();
		}
	});

	it('maps codes to localized text and falls back to the generic text', () => {
		expect(shoppingErrorText({ error: 'barcode_conflict' }, messages.pl)).toBe(messages.pl.shopping_error_barcode_conflict);
		expect(shoppingErrorText({ error: 'Some raw English message' }, messages.de)).toBe(messages.de.shopping_error_generic);
		expect(shoppingErrorText(null, messages.fr)).toBe(messages.fr.shopping_error_generic);
	});
});
