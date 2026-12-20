import type { PageServerLoad } from './$types';
import { db } from '#lib/db';
import { readEngineSettings } from '#lib/server/receiptEngines/settings';
import { localModelMemory } from '#lib/server/receiptEngines/memory';

export const load: PageServerLoad = () => ({ engine: readEngineSettings(db).engine, memory: localModelMemory() });
