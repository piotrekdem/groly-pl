import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

// Stage 3 (estimate, store comparison, catalog from the list): every new key in all
// four languages, the same placeholders, and no shopping key left unused in the app.
describe('stage 3 messages', () => {
	const STAGE_3_KEYS = [
		'shopping_estimate_status_no_price', 'shopping_estimate_status_unit_mismatch', 'shopping_estimate_status_unknown_quantity',
		'shopping_cart_unit_mismatch', 'shopping_cart_stale', 'shopping_estimate_stale', 'shopping_estimate_stale_badge',
		'shopping_estimate_no_store', 'shopping_estimate_approximate', 'shopping_estimate_hub_title', 'shopping_estimate_pick_list',
		'shopping_estimate_no_lists', 'shopping_estimate_empty', 'shopping_store_compare_title', 'shopping_store_coverage',
		'shopping_store_cheapest', 'shopping_store_partial', 'shopping_store_missing', 'shopping_store_compare_empty',
		'shopping_catalog_status_similar', 'shopping_catalog_question', 'shopping_catalog_new_product',
		'shopping_catalog_use_existing', 'shopping_catalog_create_new'
	];
	const PLACEHOLDERS: Record<string, string[]> = {
		shopping_cart_unit_mismatch: ['{count}'], shopping_cart_stale: ['{count}'], shopping_estimate_stale: ['{months}'],
		shopping_store_coverage: ['{priced}', '{total}'], shopping_store_missing: ['{names}'],
		shopping_catalog_use_existing: ['{name}'], shopping_catalog_create_new: ['{name}']
	};

	it.each(locales)('%s translates every stage 3 key with its placeholders', locale => {
		const messages = loadMessages(locale);
		for (const key of STAGE_3_KEYS) {
			expect(typeof messages[key] === 'string' && (messages[key] as string).trim().length > 0, `${locale} "${key}"`).toBe(true);
			expect(placeholders(messages[key]), `${locale} "${key}"`).toEqual(PLACEHOLDERS[key] ?? []);
		}
	});

	it('uses its own words in every language', () => {
		for (const key of STAGE_3_KEYS.filter(key => !PLACEHOLDERS[key])) {
			const texts = locales.map(locale => loadMessages(locale)[key]);
			expect(new Set(texts).size, key).toBeGreaterThan(2);
		}
	});

	it('leaves no shopping message unused in the app', () => {
		const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) return entry.name === 'paraglide' ? [] : sources(path);
			return /\.(svelte|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
		});
		const code = sources(fileURLToPath(new URL('../', import.meta.url))).join('\n');
		const unused = messageKeys(loadMessages('pl')).filter(key => /^shopping_(estimate|store|cart|catalog)_/.test(key) && !code.includes(key));
		expect(unused).toEqual([]);
	});
});
