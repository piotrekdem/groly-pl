import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { secretBox } from '#lib/server/secretBox';
import { applyLocalModelSettings, defaultLocalThreads, localModelServer } from '#lib/server/receiptEngines/localModel';
import { auditLog, checkEngineAddresses, publicEngineSettings, readEngineSettings, readLocalThreads, saveEngineSettings, usageOverview, validateEngineSettings } from '#lib/server/receiptEngines/settings';

const MAX_BODY_BYTES = 16 * 1024;

/** The receipt engine settings (keys as masks only), this month's usage and the audit log. Admins only. */
export const GET: RequestHandler = async (event) => {
	const { error } = adminGuard(event);
	if (error) return error;
	return Response.json({
		settings: publicEngineSettings(readEngineSettings(db), secretBox()),
		usage: usageOverview(db),
		audit: auditLog(db),
		local: localModelServer().status(),
		threads: { value: readLocalThreads(db), default: defaultLocalThreads() }
	});
};

/** Changes the receipt engine settings. Admins only; the answer shows masks, never a key. */
export const PUT: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const declared = Number(event.request.headers.get('content-length'));
	if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return Response.json({ error: 'invalid_settings', field: 'body' }, { status: 413 });
	const parsed = validateEngineSettings(await event.request.json().catch(() => null));
	if (!parsed.ok) return Response.json({ error: parsed.code, field: parsed.field }, { status: 400 });
	const network = await checkEngineAddresses(readEngineSettings(db), parsed.value);
	if (!network.ok) return Response.json({ error: network.code, field: network.field }, { status: 400 });
	const saved = db.transaction(tx => saveEngineSettings(tx, user!.id, parsed.value, secretBox()));
	if (!saved.ok) return Response.json({ error: saved.code, field: saved.field }, { status: saved.code === 'secret_box_unavailable' ? 503 : 400 });
	applyLocalModelSettings(saved.row, undefined, readLocalThreads(db));
	return Response.json({ settings: publicEngineSettings(saved.row, secretBox()), threads: { value: readLocalThreads(db), default: defaultLocalThreads() } });
};
