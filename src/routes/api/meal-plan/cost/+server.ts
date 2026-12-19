import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { readPlanShoppingRequest } from '#lib/server/mealPlanShopping';
import { planCost } from '#lib/server/recipeCost';

// POST /api/meal-plan/cost — Body: { dates, servings? } — cost of the planned meals per currency.
export const POST: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const request = readPlanShoppingRequest(await event.request.json().catch(() => null));
	if (!request.ok) return Response.json({ error: request.error }, { status: request.status });
	return Response.json(planCost(user!.id, { ...request.value, listId: null }));
};
