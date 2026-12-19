import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { previewPlanShopping, readPlanShoppingRequest } from '#lib/server/mealPlanShopping';

// POST /api/meal-plan/shopping/preview — Body: { dates, listId?, servings?, lang? }
// What the chosen days would add to the list; nothing is stored.
export const POST: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const request = readPlanShoppingRequest(body);
	if (!request.ok) return Response.json({ error: request.error }, { status: request.status });
	const result = previewPlanShopping(user!.id, request.value);
	if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
	return Response.json(result.preview);
};
