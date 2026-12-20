import type { LayoutServerLoad } from './$types';
import { db } from '#lib/db';
import { users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { languageFromAcceptLanguage } from '#lib/language';
import { receiptSetupPending } from '#lib/server/receiptEngines/settings';

export const load: LayoutServerLoad = async ({ locals, request }) => {
	if (!locals.user) return {
		user: null,
		settings: null,
		anonymousLang: languageFromAcceptLanguage(request.headers.get('accept-language'))
	};

	const fullUser = db.select({
		settings: users.settings,
		settingsRevision: users.settingsRevision
	}).from(users).where(eq(users.id, locals.user.id)).get();
	let settings = null;
	try {
		settings = fullUser?.settings ? JSON.parse(fullUser.settings) : {};
	} catch { settings = {}; }

	return {
		user: {
			id: locals.user.id,
			username: locals.user.username,
			role: locals.user.role
		},
		settings,
		settingsRevision: fullUser?.settingsRevision ?? 0,
		// Admins are offered the one-click first setup of receipt reading until they did it.
		receiptEngineSetup: locals.user.role === 'admin' && receiptSetupPending(db)
	};
};
