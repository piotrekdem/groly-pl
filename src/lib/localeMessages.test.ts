import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const locales = ['en', 'fr', 'de', 'pl'] as const;
type Locale = (typeof locales)[number];
type Messages = Record<string, unknown>;

function loadMessages(locale: Locale): Messages {
	return JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), 'utf8')) as Messages;
}

function messageKeys(messages: Messages): string[] {
	return Object.keys(messages).filter(key => key !== '$schema').sort();
}

function placeholders(value: unknown): string[] {
	if (typeof value !== 'string') return [];
	return [...value.matchAll(/\{[a-zA-Z_][a-zA-Z0-9_]*\}/g)].map(match => match[0]).sort();
}

describe('translation message integrity', () => {
	const reference = loadMessages('en');
	const referenceKeys = messageKeys(reference);

	it.each(locales.filter(locale => locale !== 'en'))('%s has the same message keys as English', locale => {
		expect(messageKeys(loadMessages(locale))).toEqual(referenceKeys);
	});

	it.each(locales.filter(locale => locale !== 'en'))('%s preserves every interpolation placeholder', locale => {
		const translated = loadMessages(locale);
		for (const key of referenceKeys) {
			expect(placeholders(translated[key]), `${locale} message "${key}"`).toEqual(placeholders(reference[key]));
		}
	});
});

// Keys moved out of hard-coded component text into paraglide (shopping price hub, list, AddItemBar).
const SHOPPING_KEY = /^(shopping_|voice_input_)/;

describe('shopping price hub messages', () => {
	const keysOf = (locale: Locale) => messageKeys(loadMessages(locale)).filter(key => SHOPPING_KEY.test(key));
	const reference = keysOf('pl');

	it('has shopping keys to compare', () => {
		expect(reference.length).toBeGreaterThan(100);
		for (const key of ['shopping_catalog_status_matched', 'shopping_cart_estimate_title', 'shopping_last_price', 'shopping_scanned_product_name', 'voice_input_start', 'shopping_product_delete_confirm']) {
			expect(reference).toContain(key);
		}
	});

	it.each(locales.filter(locale => locale !== 'pl'))('%s has exactly the same shopping keys as pl', locale => {
		expect(keysOf(locale)).toEqual(reference);
	});

	it.each(locales)('%s has a non-empty text for every shopping key', locale => {
		const messages = loadMessages(locale);
		for (const key of reference) {
			expect(typeof messages[key] === 'string' && (messages[key] as string).trim().length > 0, `${locale} message "${key}"`).toBe(true);
		}
	});
});
