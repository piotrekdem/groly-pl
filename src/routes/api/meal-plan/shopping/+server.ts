import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { addPlanShopping, readPlanShoppingRequest } from '#lib/server/mealPlanShopping';

// POST /api/meal-plan/shopping — Body: { dates, listId, keys, servings?, lang? }
// Adds the lines chosen in the preview (by key) to a list the person may write to.
export const POST: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const request = readPlanShoppingRequest(body);
	if (!request.ok) return Response.json({ error: request.error }, { status: request.status });
	if (!request.value.listId) return Response.json({ error: 'invalid_list' }, { status: 400 });
	if (!request.value.keys) return Response.json({ error: 'invalid_keys' }, { status: 400 });
	const result = addPlanShopping(user!.id, { ...request.value, listId: request.value.listId });
	if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
	return Response.json({ added: result.added, listId: result.listId });
};
