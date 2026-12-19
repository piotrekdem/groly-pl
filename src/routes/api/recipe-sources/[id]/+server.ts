import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { deleteRecipeSource, updateRecipeSource } from '#lib/server/recipeSources';

export const PATCH: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const result = updateRecipeSource(db, user!.id, event.params.id, body);
	if (!result.ok) {
		const { ok: _ok, status, ...failure } = result;
		return Response.json(failure, { status });
	}
	return Response.json(result.source);
};

export const DELETE: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	if (!deleteRecipeSource(db, user!.id, event.params.id)) return Response.json({ error: 'recipe_source_not_found' }, { status: 404 });
	return new Response(null, { status: 204 });
};
