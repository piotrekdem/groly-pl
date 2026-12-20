import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { shoppingError } from '#lib/shoppingErrors';
import { jobFor } from '#lib/server/receiptEngines/jobs';

/**
 * A receipt engine job of the signed-in user: `running`, `done` with the better
 * draft, or `fallback` (the built-in reading stays). Someone else's job, or one older
 * than 10 minutes, is not found.
 */
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const job = jobFor(event.params.id, user!.id);
	if (!job) return shoppingError('receipt_not_found', 404);
	return Response.json(job, { headers: { 'Cache-Control': 'no-store' } });
};
