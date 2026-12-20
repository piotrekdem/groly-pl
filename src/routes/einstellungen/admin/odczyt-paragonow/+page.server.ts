import type { PageServerLoad } from './$types';
import { db } from '#lib/db';
import { secretBox } from '#lib/server/secretBox';
import { ENGINES, auditLog, publicEngineSettings, readEngineSettings, readLocalThreads, usageOverview, type EngineId } from '#lib/server/receiptEngines/settings';
import { localModelMemory } from '#lib/server/receiptEngines/memory';
import { defaultLocalThreads, localModelServer } from '#lib/server/receiptEngines/localModel';

// Admins only: the admin layout redirects everyone else, and every endpoint this page
// calls checks adminGuard on the server again.
export const load: PageServerLoad = ({ url }) => {
	const row = readEngineSettings(db);
	const asked = url.searchParams.get('engine');
	return {
		settings: publicEngineSettings(row, secretBox()),
		usage: usageOverview(db),
		audit: auditLog(db),
		memory: localModelMemory(),
		local: localModelServer().status(),
		threads: { value: readLocalThreads(db), default: defaultLocalThreads() },
		keyFromEnv: Boolean(process.env.GROLY_SECRET_KEY?.trim()),
		engine: (ENGINES as readonly string[]).includes(asked ?? '') ? asked as EngineId : null
	};
};
