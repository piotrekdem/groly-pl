
import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { mealPlanEntries, recipes } from '#lib/db/schema';
import { eq, and, gte, lte } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { now as dbNow } from '#lib/auth';
import { addPlanShopping, previewPlanShopping, readPlanShoppingRequest } from '#lib/server/mealPlanShopping';

// GET /api/meal-plan?from=2026-04-14&to=2026-04-20
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	const from = event.url.searchParams.get('from');
	const to = event.url.searchParams.get('to');

	if (!from || !to) return Response.json({ error: 'from and to required' }, { status: 400 });

	const entries = db
		.select({
			id: mealPlanEntries.id,
			date: mealPlanEntries.date,
			recipeId: mealPlanEntries.recipeId,
			note: mealPlanEntries.note,
			servings: mealPlanEntries.servings,
			recipeTitle: recipes.title,
			recipeImageUrl: recipes.imageUrl,
			recipeServings: recipes.servings
		})
		.from(mealPlanEntries)
		.leftJoin(recipes, and(eq(mealPlanEntries.recipeId, recipes.id), eq(recipes.userId, user!.id)))
		.where(
			and(
				eq(mealPlanEntries.userId, user!.id),
				gte(mealPlanEntries.date, from),
				lte(mealPlanEntries.date, to)
			)
		)
		.all();

	return Response.json(entries);
};

// PUT /api/meal-plan — create a new entry for a date
// Body: { date, recipeId?, note?, servings? }
export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	try {
		const body = await event.request.json();
		const { date, recipeId, note, servings } = body;

		if (!date || typeof date !== 'string') return Response.json({ error: 'date required' }, { status: 400 });

		const hasContent = recipeId || (note && note.trim());
		if (!hasContent) return Response.json({ error: 'content required' }, { status: 400 });
		if (recipeId != null && (typeof recipeId !== 'string' || !db.select({ id: recipes.id }).from(recipes).where(and(eq(recipes.id, recipeId), eq(recipes.userId, user!.id))).get())) {
			return Response.json({ error: 'Rezept nicht gefunden' }, { status: 404 });
		}

		const ts = dbNow();
		const id = randomUUID();
		db.insert(mealPlanEntries).values({
			id,
			userId: user!.id,
			date,
			recipeId: recipeId ?? null,
			note: note?.trim() ?? null,
			servings: servings ?? null,
			createdAt: ts,
			updatedAt: ts
		}).run();
		return Response.json({ id });
	} catch (e) {
		console.error('PUT /api/meal-plan error:', e);
		return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
	}
};

// POST /api/meal-plan — Zutaten für ausgewählte Tage in eine Einkaufsliste schreiben
// Body: { dates: string[], listId: string } — everything the preview would add, plan notes included.
// The meal planner uses /api/meal-plan/shopping with a preview; this stays for older clients.
export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const request = readPlanShoppingRequest(body);
	if (!request.ok || !request.value.listId) return Response.json({ error: 'dates and listId required' }, { status: 400 });
	const preview = previewPlanShopping(user!.id, request.value);
	if (!preview.ok) return Response.json({ error: preview.error }, { status: preview.status });
	const keys = preview.preview.lines.filter(line => line.status === 'add' || line.status === 'note').map(line => line.key);
	const result = addPlanShopping(user!.id, { ...request.value, listId: request.value.listId, keys });
	if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
	return Response.json(result.added ? { added: result.added, listId: result.listId } : { added: 0 });
};
