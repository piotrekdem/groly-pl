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
