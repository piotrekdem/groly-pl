import type { Locale } from '#lib/paraglide/runtime';

// Supported interface languages are selected from browser preferences; English is the fallback.
export function languageFromBrowserLanguage(language: string | null): Locale {
	const tag = language?.trim().toLowerCase();
	if (tag === 'fr' || tag?.startsWith('fr-')) return 'fr';
	if (tag === 'de' || tag?.startsWith('de-')) return 'de';
	if (tag === 'pl' || tag?.startsWith('pl-')) return 'pl';
	return 'en';
}

export function languageFromAcceptLanguage(header: string | null): Locale {
	const primary = header?.split(',')[0]?.split(';')[0]?.trim() ?? null;
	return languageFromBrowserLanguage(primary);
}
