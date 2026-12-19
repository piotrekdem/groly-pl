import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { shoppingError } from '#lib/shoppingErrors';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';
import { estimateList } from '#lib/server/shoppingEstimate';

// GET ?listId=… : estimated cost of the unchecked entries of a shopping list from
// the last known prices (own, and others' with their "prices" consent). The
// requester must own the list or be an accepted member. Nothing is stored.
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const listId = (event.url.searchParams.get('listId') ?? '').trim();
	if (!listId || listId.length > 100) return shoppingError('invalid_request', 400);
	const loaded = loadSharingAccess(user!.id, listId);
	if (!loaded.ok) return shoppingError(loaded.code, loaded.status);
	return Response.json(estimateList(user!.id, listId, loaded.access), { headers: { 'Cache-Control': 'no-store' } });
};
