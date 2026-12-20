import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { MergeConflict, mergeProductInto, type MergeResult } from '#lib/server/productMerge';

// POST { sourceId, targetId }: one product into another.
// POST { sourceIds: [...], targetId }: "Scal wybrane": every selected product into the
// target, all or nothing (a barcode clash merges none of them).
export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const targetId = typeof body?.targetId === 'string' ? body.targetId : '';
	const many = Array.isArray(body?.sourceIds);
	const sourceIds: unknown[] = many ? body.sourceIds : [body?.sourceId];
	if (!targetId || !sourceIds.length || sourceIds.length > 100 || !sourceIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 64)) return shoppingError('invalid_request', 400);
	const sources = [...new Set(sourceIds as string[])];
	if (sources.includes(targetId)) return shoppingError('merge_same_product', 400);
	let result: MergeResult | null = null;
	try {
		result = db.transaction(tx => {
			let last: MergeResult | null = null;
			for (const sourceId of sources) {
				last = mergeProductInto(tx, user!.id, sourceId, targetId);
				if (!last) tx.rollback();
			}
			return last;
		});
	} catch (error) {
		if (error instanceof MergeConflict) return shoppingError('barcode_conflict', 409);
		if (error instanceof Error && /rollback/iu.test(error.name + error.message)) return shoppingError('product_not_found', 404);
		throw error;
	}
	if (!result) return shoppingError('product_not_found', 404);
	return Response.json({ ok: true, ...result, ...(many ? { merged: sources.length } : {}) });
};
