import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { allowRecipeSourceCheck, checkRecipeSourcePage } from '#lib/server/recipeSources';

/**
 * Checks one page of a site the person wants to add, once, when they ask: it is
 * fetched through the recipe import's public-address guard and nothing is kept.
 */
export const POST: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { url?: unknown } | null;
	if (!allowRecipeSourceCheck(user!.id)) return Response.json({ error: 'recipe_source_check_busy' }, { status: 429, headers: { 'Retry-After': '60' } });
	return Response.json(await checkRecipeSourcePage(body?.url));
};
