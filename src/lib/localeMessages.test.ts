import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SHOPPING_ERROR_CODES } from './shoppingErrors';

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

// Stage 4 (e-receipts, Share to Groly, several files, GDPR export): every key in all
// four languages with the same placeholders, translated, used in the app, and every
// message the app asks for exists.
describe('stage 4 messages', () => {
	const STAGE_4 = /^shopping_(?:share_|batch_|portability_|error_email_|scan_hint_email_only|scan_deposit)/;
	const reference = messageKeys(loadMessages('pl')).filter(key => STAGE_4.test(key));
	const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === 'paraglide' ? [] : sources(path);
		return /\.(svelte|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
	});
	const code = sources(fileURLToPath(new URL('../', import.meta.url))).join('\n');

	it('has the stage 4 keys', () => {
		for (const key of ['shopping_share_unavailable', 'shopping_batch_report', 'shopping_portability_request_template', 'shopping_error_email_no_receipt']) expect(reference).toContain(key);
		expect(reference.length).toBeGreaterThan(60);
	});

	it.each(locales)('%s has a text with the same placeholders for every stage 4 key', locale => {
		const messages = loadMessages(locale);
		const polish = loadMessages('pl');
		for (const key of reference) {
			expect(typeof messages[key] === 'string' && (messages[key] as string).trim().length > 0, `${locale} "${key}"`).toBe(true);
			expect(placeholders(messages[key]), `${locale} "${key}"`).toEqual(placeholders(polish[key]));
		}
	});

	it('is translated, not copied from Polish', () => {
		const polish = loadMessages('pl');
		for (const locale of ['fr', 'en', 'de'] as const) {
			const messages = loadMessages(locale);
			const copied = reference.filter(key => messages[key] === polish[key] && !/^[\p{P}\p{S}\s{}a-z_]*$/u.test(polish[key] as string));
			expect(copied, locale).toEqual([]);
		}
	});

	it('has the art. 20 request template in each language, with fields to fill in and nothing sent by the app', () => {
		for (const locale of locales) {
			const template = loadMessages(locale).shopping_portability_request_template as string;
			expect(template, locale).toMatch(/20/);
			expect(template, locale).toMatch(/2016\/679/);
			expect(template, locale).toMatch(/\[[^\]]+\]/);
			expect(template, locale).toMatch(/CSV|JSON/);
			expect(template, locale).not.toMatch(/https?:|@/);
		}
	});

	it('leaves no stage 4 message unused', () => {
		// Error texts are looked up by their API code (shopping_error_<code>).
		const errors = reference.filter(key => key.startsWith('shopping_error_'));
		expect(errors.filter(key => !(SHOPPING_ERROR_CODES as readonly string[]).includes(key.replace('shopping_error_', '')))).toEqual([]);
		expect(reference.filter(key => !key.startsWith('shopping_error_') && !code.includes(key))).toEqual([]);
	});

	it('asks only for messages that exist', () => {
		const known = new Set(messageKeys(loadMessages('pl')));
		const asked = new Set([...code.matchAll(/\b(?:t|m)\.(shopping_[a-z0-9_]+)/g)].map(match => match[1]));
		expect([...asked].filter(key => !known.has(key))).toEqual([]);
	});
});

// Stage 5 (recipe sites, local import, plan to shopping list, costs): every key in all
// four languages with the same placeholders, translated, used in the app, and every
// such message the app asks for exists.
describe('stage 5 messages', () => {
	const STAGE_5 = /^(?:recipe_sources_|recipe_import_(?:mode|file_|text_|local_)|meal_plan_preview_|meal_plan_cost_|recipe_cost_)/;
	const reference = messageKeys(loadMessages('pl')).filter(key => STAGE_5.test(key));
	const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === 'paraglide' ? [] : sources(path);
		return /\.(svelte|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
	});
	const code = sources(fileURLToPath(new URL('../', import.meta.url))).join('\n');

	it('has the stage 5 keys', () => {
		for (const key of ['recipe_sources_title', 'recipe_import_mode_text', 'recipe_import_local_no_recipe', 'meal_plan_preview_add', 'recipe_cost_per_serving', 'meal_plan_cost_title']) expect(reference).toContain(key);
		expect(reference.length).toBeGreaterThan(30);
	});

	it.each(locales)('%s has a text with the same placeholders for every stage 5 key', locale => {
		const messages = loadMessages(locale);
		const polish = loadMessages('pl');
		for (const key of reference) {
			expect(typeof messages[key] === 'string' && (messages[key] as string).trim().length > 0, `${locale} "${key}"`).toBe(true);
			expect(placeholders(messages[key]), `${locale} "${key}"`).toEqual(placeholders(polish[key]));
		}
	});

	it('is translated, not copied from Polish', () => {
		const polish = loadMessages('pl');
		for (const locale of ['fr', 'en', 'de'] as const) {
			const messages = loadMessages(locale);
			const copied = reference.filter(key => messages[key] === polish[key] && !/^[\p{P}\p{S}\s{}a-z_]*$/u.test(polish[key] as string));
			expect(copied, locale).toEqual([]);
		}
	});

	it('leaves no stage 5 message unused', () => {
		expect(reference.filter(key => !code.includes(key))).toEqual([]);
	});

	it('asks only for messages that exist', () => {
		const known = new Set(messageKeys(loadMessages('pl')));
		const asked = new Set([...code.matchAll(/\b(?:t|m)\.((?:recipe_sources_|recipe_import_|meal_plan_|recipe_cost_)[a-z0-9_]+)/g)].map(match => match[1]));
		expect([...asked].filter(key => !known.has(key))).toEqual([]);
	});
});
