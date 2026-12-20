// Rule-based, fully local translation of short grocery product names between
// PL, FR, EN and DE. It is a dictionary lookup, not machine translation: a name is
// translated only when every word is known, otherwise no automatic name is made
// and the app shows the base name.
import { normalizeProductText } from '#lib/productText';
import { ADJECTIVES, NOUNS, PRODUCT_NAME_LOCALES, type ProductNameLocale } from './dictionary';

type Gender = 'm' | 'f' | 'n' | 'p' | 'mp' | 'fp';

const GENDER_ORDER: Record<ProductNameLocale, Gender[]> = {
	pl: ['m', 'f', 'n', 'p'],
	fr: ['m', 'f', 'mp', 'fp'],
	en: [],
	de: ['m', 'f', 'n', 'p']
};

type Noun = { kind: 'noun'; text: Record<ProductNameLocale, string>; gender: Record<ProductNameLocale, Gender | null> };
type Adjective = { kind: 'adj'; forms: Record<ProductNameLocale, string[]> };
type Entry = Noun | Adjective;

const index = Object.fromEntries(PRODUCT_NAME_LOCALES.map(locale => [locale, new Map<string, Entry>()])) as Record<ProductNameLocale, Map<string, Entry>>;
const maxWords = Object.fromEntries(PRODUCT_NAME_LOCALES.map(locale => [locale, 1])) as Record<ProductNameLocale, number>;
/** Keys that more than one entry of the same language claims (reported by tests). */
export const DICTIONARY_DUPLICATES: string[] = [];

function register(locale: ProductNameLocale, form: string, entry: Entry) {
	const key = normalizeProductText(form);
	if (!key) return;
	const existing = index[locale].get(key);
	if (existing && existing !== entry) {
		DICTIONARY_DUPLICATES.push(`${locale}:${key}`);
		return;
	}
	index[locale].set(key, entry);
	maxWords[locale] = Math.max(maxWords[locale], key.split(' ').length);
}

function lines(table: string): string[][] {
	return table.split('\n').map(line => line.trim()).filter(Boolean).map(line => line.split('|').map(part => part.trim()));
}

for (const parts of lines(NOUNS)) {
	const entry: Noun = { kind: 'noun', text: {} as Noun['text'], gender: {} as Noun['gender'] };
	const forms: [ProductNameLocale, string[]][] = [];
	PRODUCT_NAME_LOCALES.forEach((locale, position) => {
		const [main, ...aliases] = parts[position].split(',').map(form => form.trim());
		const [text, gender] = main.split(':');
		entry.text[locale] = text;
		entry.gender[locale] = (gender as Gender | undefined) ?? null;
		forms.push([locale, [text, ...aliases]]);
	});
	for (const [locale, list] of forms) for (const form of list) register(locale, form, entry);
}

for (const parts of lines(ADJECTIVES)) {
	const entry: Adjective = { kind: 'adj', forms: {} as Adjective['forms'] };
	PRODUCT_NAME_LOCALES.forEach((locale, position) => {
		const [main, ...aliases] = parts[position].split(',').map(form => form.trim());
		entry.forms[locale] = main.split('/');
		for (const form of [...entry.forms[locale], ...aliases]) register(locale, form, entry);
	});
}

// Numbers, sizes and percentages are copied unchanged ("3,2%", "500g", "1 l", "x6").
const KEEP_TOKEN = /^(?:\d+(?:[.,]\d+)?(?:%|g|kg|dag|ml|l|cl|szt\.?|pcs|x)?|x\d+|g|kg|dag|ml|l|cl|szt\.?|pcs|%)$/iu;

type Segment = { kind: 'keep'; text: string } | { kind: 'entry'; entry: Entry };

function segment(name: string, locale: ProductNameLocale): Segment[] | null {
	const tokens = name.trim().split(/\s+/u).filter(Boolean);
	const folded = tokens.map(token => normalizeProductText(token));
	const segments: Segment[] = [];
	let position = 0;
	while (position < tokens.length) {
		if (KEEP_TOKEN.test(tokens[position])) {
			segments.push({ kind: 'keep', text: tokens[position] });
			position++;
			continue;
		}
		if (!folded[position]) { // punctuation only, e.g. "-"
			position++;
			continue;
		}
		let matched = false;
		for (let length = Math.min(maxWords[locale], tokens.length - position); length >= 1; length--) {
			const key = folded.slice(position, position + length).filter(Boolean).join(' ');
			const entry = index[locale].get(key);
			if (entry) {
				segments.push({ kind: 'entry', entry });
				position += length;
				matched = true;
				break;
			}
		}
		if (!matched) return null;
	}
	return segments;
}

function adjectiveForm(adjective: Adjective, locale: ProductNameLocale, gender: Gender | null): string {
	const forms = adjective.forms[locale];
	if (forms.length === 1) return forms[0];
	const order = GENDER_ORDER[locale];
	let wanted: Gender = gender ?? order[0];
	if (locale === 'fr' && wanted === 'n') wanted = 'm';
	if (locale === 'fr' && wanted === 'p') wanted = 'mp';
	if (locale !== 'fr' && (wanted === 'mp' || wanted === 'fp')) wanted = 'p';
	return forms[order.indexOf(wanted)] ?? forms[0];
}

/** Translates a product name from one language to another, or null when a word is unknown. */
export function translateProductName(name: string, from: ProductNameLocale, to: ProductNameLocale): string | null {
	if (from === to) return null;
	const segments = segment(name, from);
	if (!segments) return null;
	const nouns = segments.filter((part): part is { kind: 'entry'; entry: Noun } => part.kind === 'entry' && part.entry.kind === 'noun');
	if (nouns.length !== 1) return null; // "sól i pieprz", adjectives only, etc.
	const noun = nouns[0].entry;
	const gender = noun.gender[to];
	const adjectives = segments.filter((part): part is { kind: 'entry'; entry: Adjective } => part.kind === 'entry' && part.entry.kind === 'adj')
		.map(part => adjectiveForm(part.entry, to, gender));
	const kept = segments.filter((part): part is { kind: 'keep'; text: string } => part.kind === 'keep').map(part => part.text);
	// Product-label word order: noun first in PL and FR ("Mleko świeże", "Lait frais"),
	// adjectives first in EN and DE ("Fresh milk", "Frische Milch").
	const words = to === 'pl' || to === 'fr' ? [noun.text[to], ...adjectives, ...kept] : [...adjectives, noun.text[to], ...kept];
	const result = words.join(' ');
	const first = name.trim().charAt(0);
	const capitalise = first !== '' && first === first.toLocaleUpperCase() && first !== first.toLocaleLowerCase();
	return capitalise ? result.charAt(0).toLocaleUpperCase(to) + result.slice(1) : result;
}

/** True when every word of `name` is known in `locale`. */
export function isKnownInLocale(name: string, locale: ProductNameLocale): boolean {
	const segments = segment(name, locale);
	return !!segments && segments.some(part => part.kind === 'entry');
}

/**
 * Guesses the language of a product name from the dictionary. When several (or no)
 * languages know every word, `fallback` (usually the app language) wins if possible.
 */
export function detectProductNameLocale(name: string, fallback: ProductNameLocale): ProductNameLocale {
	const candidates = PRODUCT_NAME_LOCALES.filter(locale => isKnownInLocale(name, locale));
	if (!candidates.length || candidates.includes(fallback)) return fallback;
	return candidates[0];
}

/**
 * Automatic names for the other three languages. A translation equal to the base
 * name (e.g. "Ketchup") is left out, because the base name already covers it.
 */
export function automaticProductNames(name: string, from: ProductNameLocale): Partial<Record<ProductNameLocale, string>> {
	const base = normalizeProductText(name);
	const result: Partial<Record<ProductNameLocale, string>> = {};
	for (const locale of PRODUCT_NAME_LOCALES) {
		if (locale === from) continue;
		const translated = translateProductName(name, from, locale);
		if (translated && normalizeProductText(translated) !== base) result[locale] = translated;
	}
	return result;
}

/**
 * The generic product a receipt name stands for, from the local dictionary, in all
 * four languages ("TOMATE GRAPPE" → Pomidory / Tomates / Tomatoes / Tomaten). The
 * head noun is looked for where product labels put it: at the start of a PL or FR
 * name ("CHAMPIGNON DE PARIS", "MAIS JEUNES GRAINS"), at the end of an EN or DE one
 * ("WHOLE MILK", "BIO VOLLMILCH"); the longest known phrase wins. The receipt's own
 * language is tried first, then the others. Null when no head noun is known.
 */
export function genericProductNames(name: string, preferred: ProductNameLocale): Record<ProductNameLocale, string> | null {
	const tokens = nameTokens(name);
	if (!tokens.length) return null;
	const order = [preferred, ...PRODUCT_NAME_LOCALES.filter(locale => locale !== preferred)];
	for (const locale of order) {
		const entry = headNoun(tokens, locale);
		if (!entry) continue;
		const result = {} as Record<ProductNameLocale, string>;
		for (const target of PRODUCT_NAME_LOCALES) result[target] = entry.text[target].charAt(0).toLocaleUpperCase(target) + entry.text[target].slice(1);
		return result;
	}
	return null;
}

/**
 * Languages whose dictionary knows the head noun of a receipt name, where that
 * language puts it ("AROME VANILLE" → fr). A hint for the receipt language.
 */
export function headNounLocales(name: string): ProductNameLocale[] {
	const tokens = nameTokens(name);
	return tokens.length ? PRODUCT_NAME_LOCALES.filter(locale => headNoun(tokens, locale)) : [];
}

const nameTokens = (name: string) => name.trim().split(/\s+/u).map(token => normalizeProductText(token)).filter(Boolean);

/** The longest known noun phrase at the start (PL, FR) or at the end (EN, DE) of the name. */
function headNoun(tokens: string[], locale: ProductNameLocale): Noun | null {
	const atStart = locale === 'pl' || locale === 'fr';
	for (let length = Math.min(maxWords[locale], tokens.length); length >= 1; length--) {
		const words = atStart ? tokens.slice(0, length) : tokens.slice(tokens.length - length);
		const entry = index[locale].get(words.join(' '));
		if (entry?.kind === 'noun') return entry;
	}
	return null;
}
