import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { createRecipeSource, listRecipeSources } from '#lib/server/recipeSources';

/** The signed-in person's own recipe sites. */
export const GET: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	return Response.json({ sources: listRecipeSources(db, user!.id) });
};

export const POST: RequestHandler = async event => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const result = createRecipeSource(db, user!.id, body);
	if (!result.ok) {
		const { ok: _ok, status, ...failure } = result;
		return Response.json(failure, { status });
	}
	return Response.json(result.source, { status: 201 });
};
