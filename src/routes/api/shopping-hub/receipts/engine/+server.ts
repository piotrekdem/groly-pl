import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { readEngineSettings } from '#lib/server/receiptEngines/settings';
import { externalService, userReceiptsLocalOnly } from '#lib/server/receiptEngines/externalService';

/**
 * For the line on the scan screen: whether photos of this user's receipts go to a
 * service outside the home network. Any signed-in user; no address, key or limit.
 */
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const service = externalService(readEngineSettings(db));
	return Response.json({
		external: service ? { provider: service.provider } : null,
		localOnly: userReceiptsLocalOnly(db, user!.id)
	}, { headers: { 'Cache-Control': 'no-store' } });
};
