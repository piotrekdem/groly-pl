import type { Locale } from '#lib/paraglide/runtime';

// German and Polish are selected for matching browser preferences; English is the fallback.
export function languageFromBrowserLanguage(language: string | null): Locale {
	const tag = language?.trim().toLowerCase();
	if (tag === 'de' || tag?.startsWith('de-')) return 'de';
	if (tag === 'pl' || tag?.startsWith('pl-')) return 'pl';
	return 'en';
}

export function languageFromAcceptLanguage(header: string | null): Locale {
	return languageFromBrowserLanguage(header?.split(',')[0]?.split(';')[0] ?? null);
}
