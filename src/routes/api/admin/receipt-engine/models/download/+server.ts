import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { modelDownloads } from '#lib/server/receiptEngines/modelAdmin';
import { audit } from '#lib/server/receiptEngines/settings';

/** Starts downloading a catalog model `{ id }` in the background. Admins only. */
export const POST: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { id?: unknown } | null;
	const id = typeof body?.id === 'string' ? body.id : '';
	const started = await modelDownloads(user!.id).start(id);
	if (!started.ok) return Response.json({ error: started.error }, { status: started.error === 'unknown_model' ? 400 : 409 });
	db.transaction(tx => audit(tx, user!.id, 'model_download_started', { model: id }));
	return Response.json({ ok: true, download: modelDownloads().status() });
};

/** Cancels the running download; its partial files are removed. Admins only. */
export const DELETE: RequestHandler = async (event) => {
	const { error } = adminGuard(event);
	if (error) return error;
	return Response.json({ ok: modelDownloads().cancel() });
};
