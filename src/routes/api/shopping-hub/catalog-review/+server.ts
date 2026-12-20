import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { fillMissingCategories, fillMissingNames, mergeSuggestions, rejectMergeSuggestion } from '#lib/server/catalogReview';

// The local catalog check of the signed-in user (no outside service).
// GET: suggested merges; writes nothing.
// POST { action: 'run' }: fills missing names from the dictionary and the categories the
// user did not choose, then the suggestions.
// POST { action: 'reject', productIds: [a, b] }: the two products are different; never suggested again.

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	return Response.json({ suggestions: mergeSuggestions(db, user!.id) }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { action?: unknown; productIds?: unknown } | null;
	if (body?.action === 'run') {
		const { filled, categorized } = db.transaction(tx => ({ filled: fillMissingNames(tx, user!.id), categorized: fillMissingCategories(tx, user!.id) }));
		return Response.json({ ok: true, filled, categorized, suggestions: mergeSuggestions(db, user!.id) });
	}
	if (body?.action === 'reject') {
		const ids = Array.isArray(body.productIds) ? body.productIds : [];
		if (ids.length !== 2 || !ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 64)) return shoppingError('invalid_request', 400);
		const done = db.transaction(tx => rejectMergeSuggestion(tx, user!.id, ids[0] as string, ids[1] as string));
		if (!done) return shoppingError('product_not_found', 404);
		return Response.json({ ok: true, suggestions: mergeSuggestions(db, user!.id) });
	}
	return shoppingError('invalid_request', 400);
};
