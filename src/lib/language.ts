import type { Locale } from '#lib/paraglide/runtime';

// German is shown only for German browser preferences. English is the fallback
// for every other language because those languages have no translations yet.
export function languageFromBrowserLanguage(language: string | null): Locale {
	const tag = language?.trim().toLowerCase();
	if (tag === 'de' || tag?.startsWith('de-')) return 'de';
	if (tag === 'pl' || tag?.startsWith('pl-')) return 'pl';
	return 'en';
}

export function languageFromAcceptLanguage(header: string | null): Locale {
	return languageFromBrowserLanguage(header?.split(',')[0]?.split(';')[0] ?? null);
}
