import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { ENGINES, confirmReceiptSetup, type EngineId } from '#lib/server/receiptEngines/settings';

/**
 * First setup of receipt reading: the admin confirms the engine chosen on the setup
 * screen. The basic engine needs nothing more; any other engine is configured next
 * in the receipt reading panel, so the answer names where to go. Admins only.
 */
export const POST: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { engine?: unknown } | null;
	const engine = ENGINES.find(entry => entry === body?.engine) as EngineId | undefined;
	if (!engine) return Response.json({ error: 'invalid_settings', field: 'engine' }, { status: 400 });
	db.transaction(tx => confirmReceiptSetup(tx, user!.id, engine));
	return Response.json({ ok: true, next: engine === 'tesseract' ? '/' : `/einstellungen/admin/odczyt-paragonow?engine=${engine}` });
};
