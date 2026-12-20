import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { appMeta } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { rotateMasterKey, secretSalt, secretsDirectory, setSecretBox } from '#lib/server/secretBox';
import { audit, resealKeys } from '#lib/server/receiptEngines/settings';

/**
 * New master key for stored secrets: every key is re-encrypted in one transaction,
 * the old key file stays until the next successful start. Admins only. Not possible
 * while GROLY_SECRET_KEY is set (the key then lives outside the app).
 */
export const POST: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const salt = secretSalt({
		get: key => db.select().from(appMeta).where(eq(appMeta.key, key)).get()?.value ?? null,
		set: (key, value) => { db.insert(appMeta).values({ key, value }).onConflictDoNothing().run(); }
	});
	let result: ReturnType<typeof resealKeys> = { resealed: [], removed: [] };
	try {
		const box = rotateMasterKey(secretsDirectory(process.env.DATABASE_URL ?? './data/groly.db'), salt, (from, to) => {
			result = db.transaction(tx => resealKeys(tx, from, to));
		});
		setSecretBox(box);
		db.transaction(tx => audit(tx, user!.id, 'key_rotated', { resealed: result.resealed, removed: result.removed }));
		return Response.json({ ok: true, kid: box.kid, ...result });
	} catch (failure) {
		if (failure instanceof Error && failure.message === 'secret_key_from_env') return Response.json({ error: 'secret_key_from_env' }, { status: 409 });
		console.error('[groly:secrets] Key rotation failed; the previous key stays in use.');
		return Response.json({ error: 'rotation_failed' }, { status: 500 });
	}
};
