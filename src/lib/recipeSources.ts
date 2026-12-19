// Recipe sites shown on the recipe import page: a short list of well-known sites
// per language, plus the person's own sites (stored per account, see 5.2). They are
// plain links: the app downloads nothing from them in the background. A recipe is
// fetched only when the person pastes its address into the import.

export const RECIPE_SOURCE_LOCALES = ['pl', 'fr', 'en', 'de'] as const;
export type RecipeSourceLocale = (typeof RECIPE_SOURCE_LOCALES)[number];

export type RecommendedRecipeSource = { id: string; name: string; url: string; locale: RecipeSourceLocale };

const site = (locale: RecipeSourceLocale, id: string, name: string, url: string): RecommendedRecipeSource => ({ id: `${locale}-${id}`, name, url, locale });

export const RECOMMENDED_RECIPE_SOURCES: readonly RecommendedRecipeSource[] = [
	site('pl', 'kwestiasmaku', 'Kwestia Smaku', 'https://www.kwestiasmaku.com/'),
	site('pl', 'aniagotuje', 'AniaGotuje', 'https://aniagotuje.pl/'),
	site('pl', 'przepisy', 'Przepisy.pl', 'https://www.przepisy.pl/'),
	site('pl', 'mojewypieki', 'Moje Wypieki', 'https://www.mojewypieki.com/'),
	site('fr', 'marmiton', 'Marmiton', 'https://www.marmiton.org/'),
	site('fr', '750g', '750g', 'https://www.750g.com/'),
	site('fr', 'cuisineaz', 'Cuisine AZ', 'https://www.cuisineaz.com/'),
	site('fr', 'jdf', 'Journal des Femmes Cuisine', 'https://cuisine.journaldesfemmes.fr/'),
	site('en', 'bbcgoodfood', 'BBC Good Food', 'https://www.bbcgoodfood.com/'),
	site('en', 'allrecipes', 'Allrecipes', 'https://www.allrecipes.com/'),
	site('en', 'seriouseats', 'Serious Eats', 'https://www.seriouseats.com/'),
	site('en', 'thekitchn', 'The Kitchn', 'https://www.thekitchn.com/'),
	site('de', 'chefkoch', 'Chefkoch', 'https://www.chefkoch.de/'),
	site('de', 'lecker', 'Lecker', 'https://www.lecker.de/'),
	site('de', 'essen-und-trinken', 'Essen & Trinken', 'https://www.essen-und-trinken.de/'),
	site('de', 'kitchenstories', 'Kitchen Stories', 'https://www.kitchenstories.com/de')
];

export const isRecipeSourceLocale = (value: unknown): value is RecipeSourceLocale =>
	typeof value === 'string' && (RECIPE_SOURCE_LOCALES as readonly string[]).includes(value);

/** Source language for an app language ("pl-PL" -> "pl"); English for anything else. */
export function recipeSourceLocale(appLang: string | null | undefined): RecipeSourceLocale {
	const base = (appLang ?? '').toLowerCase().split(/[-_]/u)[0];
	return isRecipeSourceLocale(base) ? base : 'en';
}

/** Recommended sites of one language, or of all four (the app language first). */
export function recommendedRecipeSources(filter: RecipeSourceLocale | 'all', appLang?: string | null): RecommendedRecipeSource[] {
	if (filter !== 'all') return RECOMMENDED_RECIPE_SOURCES.filter(source => source.locale === filter);
	const first = recipeSourceLocale(appLang);
	return [...RECOMMENDED_RECIPE_SOURCES].sort((a, b) => Number(b.locale === first) - Number(a.locale === first));
}

export const RECIPE_SOURCE_NAME_MAX = 80;
export const RECIPE_SOURCE_URL_MAX = 500;
export const RECIPE_SOURCES_PER_USER = 50;

export type RecipeSourceInput = { name: string; url: string; locale: RecipeSourceLocale };
export type RecipeSourceProblem = 'name' | 'url' | 'locale';

/**
 * Checks a site the person adds: a name, an http(s) address without user name or
 * password, and one of the four languages. Returns the cleaned value or the field
 * that is wrong. This is only the shape of the address; whether it is a public
 * page is checked on the server (recipeImportSecurity) when it is tested.
 */
export function validateRecipeSource(input: unknown): { ok: true; value: RecipeSourceInput } | { ok: false; field: RecipeSourceProblem } {
	const record = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
	const name = typeof record.name === 'string' ? record.name.replace(/\s+/gu, ' ').trim() : '';
	if (!name || name.length > RECIPE_SOURCE_NAME_MAX) return { ok: false, field: 'name' };
	const raw = typeof record.url === 'string' ? record.url.trim() : '';
	let url: URL;
	try { url = new URL(raw); } catch { return { ok: false, field: 'url' }; }
	if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.') || raw.length > RECIPE_SOURCE_URL_MAX) return { ok: false, field: 'url' };
	if (!isRecipeSourceLocale(record.locale)) return { ok: false, field: 'locale' };
	return { ok: true, value: { name, url: url.toString(), locale: record.locale } };
}

/** Host shown under a site name ("www.marmiton.org" -> "marmiton.org"). */
export const recipeSourceHost = (url: string) => {
	try { return new URL(url).hostname.replace(/^www\./u, ''); } catch { return url; }
};
