import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { modelsOverview } from '#lib/server/receiptEngines/modelAdmin';
import { deleteModelFile } from '#lib/server/receiptEngines/modelStore';
import { applyLocalModelSettings, modelsDirectory, parseLocalModel } from '#lib/server/receiptEngines/localModel';
import { audit, readEngineSettings, saveEngineSettings } from '#lib/server/receiptEngines/settings';

/**
 * Models for the local engine: the catalog, the files in <data>/models (with SHA-256
 * when `?hash=1`, "Refresh list"), the running download and free space. Admins only.
 */
export const GET: RequestHandler = async (event) => {
	const { error } = adminGuard(event);
	if (error) return error;
	return Response.json(await modelsOverview(event.url.searchParams.get('hash') === '1'));
};

/** Deletes one model file (`?name=`); a chosen pair that loses a file is unset. Admins only. */
export const DELETE: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const name = event.url.searchParams.get('name') ?? '';
	if (!deleteModelFile(modelsDirectory(), name)) return Response.json({ error: 'not_found' }, { status: 404 });
	db.transaction(tx => {
		audit(tx, user!.id, 'model_deleted', { file: name });
		const chosen = parseLocalModel(readEngineSettings(tx).localModel);
		if (chosen && (chosen.model === name || chosen.mmproj === name)) saveEngineSettings(tx, user!.id, { keys: {}, removeKeys: [], localModel: null }, null);
	});
	applyLocalModelSettings(readEngineSettings(db));
	return Response.json(await modelsOverview());
};
