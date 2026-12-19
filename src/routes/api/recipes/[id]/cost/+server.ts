import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { COST_MAX_SERVINGS, recipeCost } from '#lib/server/recipeCost';

// GET /api/recipes/:id/cost?servings=2 — cost of the recipe and of one serving, per currency.
export const GET: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const raw = event.url.searchParams.get('servings');
	const servings = raw === null ? undefined : Number(raw);
	if (servings !== undefined && (!Number.isInteger(servings) || servings < 1 || servings > COST_MAX_SERVINGS)) {
		return Response.json({ error: 'invalid_servings' }, { status: 400 });
	}
	const cost = recipeCost(user!.id, event.params.id, servings);
	if (!cost) return Response.json({ error: 'recipe_not_found' }, { status: 404 });
	return Response.json(cost);
};
