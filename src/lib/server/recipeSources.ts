// A person's own recipe sites (table recipe_sources). Every query is scoped by
// userId: nobody can list, change or remove another account's sites. Adding a
// site stores a link only; a page is fetched just once, when the person asks to
// check it, and then only through the public-address guard of the recipe import.
import { and, asc, eq, sql } from 'drizzle-orm';
import { generateId } from '#lib/auth';
import type { db as database } from '#lib/db';
import { recipeSources } from '#lib/db/schema';
import { RECIPE_SOURCES_PER_USER, validateRecipeSource, type RecipeSourceLocale, type RecipeSourceProblem } from '#lib/recipeSources';
import { parseRecipeHtml } from '#lib/server/recipeImport';
import { parsePublicRecipeUrl } from '#lib/server/recipeImportSecurity';
import { fetchPublicResource } from '#lib/server/publicNetwork';

type Db = typeof database;
export type RecipeSourceRow = { id: string; name: string; url: string; locale: RecipeSourceLocale; createdAt: number };
export type RecipeSourceFailure =
	| { ok: false; status: 400; error: 'invalid_recipe_source'; field: RecipeSourceProblem }
	| { ok: false; status: 404; error: 'recipe_source_not_found' }
	| { ok: false; status: 409; error: 'recipe_source_exists' | 'recipe_source_limit' };

const columns = { id: recipeSources.id, name: recipeSources.name, url: recipeSources.url, locale: recipeSources.locale, createdAt: recipeSources.createdAt };

export function listRecipeSources(db: Db, userId: string): RecipeSourceRow[] {
	return db.select(columns).from(recipeSources).where(eq(recipeSources.userId, userId)).orderBy(asc(recipeSources.createdAt), asc(recipeSources.id)).all();
}

const sameSite = (db: Db, userId: string, url: string, locale: RecipeSourceLocale, exceptId?: string) =>
	db.select({ id: recipeSources.id }).from(recipeSources)
		.where(and(eq(recipeSources.userId, userId), eq(recipeSources.url, url), eq(recipeSources.locale, locale))).all()
		.some(row => row.id !== exceptId);

export function createRecipeSource(db: Db, userId: string, input: unknown, now = Date.now()): { ok: true; source: RecipeSourceRow } | RecipeSourceFailure {
	const checked = validateRecipeSource(input);
	if (!checked.ok) return { ok: false, status: 400, error: 'invalid_recipe_source', field: checked.field };
	const { name, url, locale } = checked.value;
	return db.transaction(tx => {
		const count = tx.select({ n: sql<number>`count(*)` }).from(recipeSources).where(eq(recipeSources.userId, userId)).get()?.n ?? 0;
		if (count >= RECIPE_SOURCES_PER_USER) return { ok: false as const, status: 409 as const, error: 'recipe_source_limit' as const };
		if (sameSite(tx as unknown as Db, userId, url, locale)) return { ok: false as const, status: 409 as const, error: 'recipe_source_exists' as const };
		const source = { id: generateId(16), name, url, locale, createdAt: now };
		tx.insert(recipeSources).values({ ...source, userId }).run();
		return { ok: true as const, source };
	});
}

export function updateRecipeSource(db: Db, userId: string, id: string, input: unknown): { ok: true; source: RecipeSourceRow } | RecipeSourceFailure {
	const current = db.select(columns).from(recipeSources).where(and(eq(recipeSources.id, id), eq(recipeSources.userId, userId))).get();
	if (!current) return { ok: false, status: 404, error: 'recipe_source_not_found' };
	const patch = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
	const checked = validateRecipeSource({ name: patch.name ?? current.name, url: patch.url ?? current.url, locale: patch.locale ?? current.locale });
	if (!checked.ok) return { ok: false, status: 400, error: 'invalid_recipe_source', field: checked.field };
	if (sameSite(db, userId, checked.value.url, checked.value.locale, id)) return { ok: false, status: 409, error: 'recipe_source_exists' };
	db.update(recipeSources).set(checked.value).where(and(eq(recipeSources.id, id), eq(recipeSources.userId, userId))).run();
	return { ok: true, source: { ...current, ...checked.value } };
}

export function deleteRecipeSource(db: Db, userId: string, id: string): boolean {
	return db.delete(recipeSources).where(and(eq(recipeSources.id, id), eq(recipeSources.userId, userId))).run().changes > 0;
}

export type RecipeSourceCheck =
	| { result: 'recipe'; title: string }
	| { result: 'page' }
	| { result: 'unreachable' }
	| { result: 'blocked' };

type PageFetcher = (url: string) => Promise<{ html: string; finalUrl: string }>;

/** One request to a public page (the recipe import's guard: no private or local addresses, pinned DNS, size and time limits). */
const fetchPage: PageFetcher = async url => {
	const { response, finalUrl } = await fetchPublicResource(url, 'text/html,application/xhtml+xml', 10_000, 3 * 1024 * 1024);
	if (!response.ok) throw new Error(`HTTP_${response.status}`);
	return { html: await response.text(), finalUrl };
};

/**
 * Checks once, on the person's request, whether a page of their site can be read
 * and holds a recipe the import understands. Nothing is stored.
 */
export async function checkRecipeSourcePage(rawUrl: unknown, fetcher: PageFetcher = fetchPage): Promise<RecipeSourceCheck> {
	const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
	if (!url || url.length > 2000 || !parsePublicRecipeUrl(url)) return { result: 'blocked' };
	let page: { html: string; finalUrl: string };
	try {
		page = await fetcher(url);
	} catch (cause) {
		// The guard refuses private and local addresses (also after DNS and redirects).
		const reason = cause instanceof Error ? cause.message : '';
		return /URL_NOT_ALLOWED|INVALID_REDIRECT/u.test(reason) ? { result: 'blocked' } : { result: 'unreachable' };
	}
	const recipe = parseRecipeHtml(page.html, page.finalUrl);
	return recipe ? { result: 'recipe', title: recipe.title } : { result: 'page' };
}

// At most a few checks per account and minute: each one is a real request to the web.
const CHECKS_PER_MINUTE = 6;
const recentChecks = new Map<string, number[]>();

export function allowRecipeSourceCheck(userId: string, now = Date.now()): boolean {
	const recent = (recentChecks.get(userId) ?? []).filter(at => now - at < 60_000);
	if (recent.length >= CHECKS_PER_MINUTE) { recentChecks.set(userId, recent); return false; }
	recent.push(now);
	recentChecks.set(userId, recent);
	return true;
}

export function resetRecipeSourceChecksForTests() { recentChecks.clear(); }
