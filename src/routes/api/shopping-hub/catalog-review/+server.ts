import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { MAX_MERGE_SUGGESTIONS, allMergeSuggestions, fillMissingCategories, fillMissingNames, mergeSurePairs, rejectMergeSuggestion } from '#lib/server/catalogReview';

/** The suggestions shown and how many sure pairs "Scal wszystkie pewne" would merge. */
function suggestionsOf(userId: string) {
	const all = allMergeSuggestions(db, userId);
	return { suggestions: all.slice(0, MAX_MERGE_SUGGESTIONS), sure: all.filter(pair => pair.confidence === 'high').length };
}

// The local catalog check of the signed-in user (no outside service).
// GET: suggested merges; writes nothing.
// POST { action: 'run' }: fills missing names from the dictionary and the categories the
// user did not choose, then the suggestions.
// POST { action: 'merge_high' }: "Scal wszystkie pewne": merges every sure pair; answers merged and skipped.
// POST { action: 'reject', productIds: [a, b] }: the two products are different; never suggested again.

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	return Response.json(suggestionsOf(user!.id), { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { action?: unknown; productIds?: unknown } | null;
	if (body?.action === 'run') {
		const { filled, categorized } = db.transaction(tx => ({ filled: fillMissingNames(tx, user!.id), categorized: fillMissingCategories(tx, user!.id) }));
		return Response.json({ ok: true, filled, categorized, ...suggestionsOf(user!.id) });
	}
	if (body?.action === 'merge_high') {
		const { merged, skipped } = db.transaction(tx => mergeSurePairs(tx, user!.id));
		return Response.json({ ok: true, merged, skipped, ...suggestionsOf(user!.id) });
	}
	if (body?.action === 'reject') {
		const ids = Array.isArray(body.productIds) ? body.productIds : [];
		if (ids.length !== 2 || !ids.every(id => typeof id === 'string' && id.length > 0 && id.length <= 64)) return shoppingError('invalid_request', 400);
		const done = db.transaction(tx => rejectMergeSuggestion(tx, user!.id, ids[0] as string, ids[1] as string));
		if (!done) return shoppingError('product_not_found', 404);
		return Response.json({ ok: true, ...suggestionsOf(user!.id) });
	}
	return shoppingError('invalid_request', 400);
};
