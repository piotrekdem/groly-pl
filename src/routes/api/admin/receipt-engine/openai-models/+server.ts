import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { secretBox } from '#lib/server/secretBox';
import { readEngineSettings } from '#lib/server/receiptEngines/settings';
import { listModels, openAiTarget } from '#lib/server/receiptEngines/openaiCompatible';
import { EngineFailure } from '#lib/server/receiptEngines/types';

/** Model names offered by the saved OpenAI-compatible service (`GET /models`). Admins only. */
export const GET: RequestHandler = async (event) => {
	const { error } = adminGuard(event);
	if (error) return error;
	const target = openAiTarget(readEngineSettings(db), secretBox());
	if (target.keyUnreadable) return Response.json({ error: 'key_unreadable' }, { status: 409 });
	if (!target.baseUrl) return Response.json({ error: 'not_configured' }, { status: 409 });
	try {
		return Response.json({ models: await listModels({ baseUrl: target.baseUrl, key: target.key, policy: target.policy }) });
	} catch (failure) {
		return Response.json({ error: failure instanceof EngineFailure ? failure.code : 'failed' }, { status: 502 });
	}
};
