import type { Locale } from '#lib/paraglide/runtime';

// German and Polish are selected for matching browser preferences; English is the fallback.
export function languageFromBrowserLanguage(language: string | null): Locale {
	const tag = language?.trim().toLowerCase();
	if (tag === 'de' || tag?.startsWith('de-')) return 'de';
	if (tag === 'pl' || tag?.startsWith('pl-')) return 'pl';
	return 'en';
}

export function languageFromAcceptLanguage(header: string | null): Locale {
	const candidates = header?.split(',').map(part => part.trim().split(';')[0].trim()).filter(Boolean) ?? [];
	for (const candidate of candidates) {
		const tag = candidate.toLowerCase();
		if (tag === 'de' || tag.startsWith('de-')) return 'de';
		if (tag === 'pl' || tag.startsWith('pl-')) return 'pl';
		if (tag === 'en' || tag.startsWith('en-')) return 'en';
	}
	return 'en';
}
