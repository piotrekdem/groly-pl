import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/db', async () => {
	const { default: Database } = await import('better-sqlite3');
	const { drizzle } = await import('drizzle-orm/better-sqlite3');
	const { migrate } = await import('drizzle-orm/better-sqlite3/migrator');
	const schema = await import('#lib/db/schema');
	const sqlite = new Database(':memory:');
	sqlite.pragma('foreign_keys = ON');
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: './src/lib/db/migrations' });
	return { db, sqlite };
});

import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, sqlite } from '#lib/db';
import { users } from '#lib/db/schema';
import { createUser, login } from '#lib/auth';
import { parseReceiptText } from '#lib/receipts/index';
import { SecretBox } from '#lib/server/secretBox';
import * as engineRoute from '../../../routes/api/shopping-hub/receipts/engine/+server';
import { externalService, homeNetworkHost, userReceiptsLocalOnly } from './externalService';
import { planEngine, registerEngine } from './orchestrator';
import { readEngineSettings, saveEngineSettings, type EngineSettingsPatch, type EngineSettingsRow } from './settings';

const box = new SecretBox([randomBytes(32)], randomBytes(16));
const INCOMPLETE = ['CARREFOUR', '19/12/2026 17:15', 'CAFE 3,10', 'THE', 'SUCRE 1,20', 'TOTAL A PAYER 6,50'];
const incomplete = parseReceiptText(INCOMPLETE.map(text => ({ text, confidence: 90 })), { country: 'FR', ocr: true });

let alice: { id: string; session: string };
const configure = (patch: Partial<EngineSettingsPatch>) => {
	const saved = saveEngineSettings(db, alice.id, { keys: {}, removeKeys: [], ...patch }, box);
	if (!saved.ok) throw new Error(saved.code);
	return saved.row;
};
const row = (patch: Partial<EngineSettingsRow>) => ({ ...readEngineSettings(db), ...patch }) as EngineSettingsRow;
const setLocalOnly = (value: boolean) =>
	db.update(users).set({ settings: JSON.stringify({ receiptsLocalOnly: value }) }).where(eq(users.id, alice.id)).run();
const get = (session: string) => engineRoute.GET({
	params: {}, url: new URL('http://localhost/api/shopping-hub/receipts/engine'), route: { id: null }, locals: {},
	request: new Request('http://localhost/api/shopping-hub/receipts/engine'),
	cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} }, getClientAddress: () => '127.0.0.1'
} as never);

beforeEach(async () => {
	sqlite.exec('DELETE FROM users; DELETE FROM receipt_engine_settings');
	const id = await createUser('alice', 'Password123');
	alice = { id, session: (await login('alice', 'Password123'))!.sessionId };
	registerEngine('openai', () => ({ id: 'openai', available: () => ({ ok: true }), extract: async () => ({}) }));
});

describe('external service', () => {
	it('tells home network addresses from external ones', () => {
		for (const host of ['127.0.0.1', '192.168.1.20', '10.0.0.5', '[fd00::1]', 'localhost', 'host.docker.internal', 'ollama', 'nas.local', 'gpu.lan', 'box.home.arpa'])
			expect(homeNetworkHost(host), host).toBe(true);
		for (const host of ['api.openai.com', 'generativelanguage.googleapis.com', '8.8.8.8', 'openrouter.ai', ''])
			expect(homeNetworkHost(host), host).toBe(false);
	});

	it('names the service that reads the photos', () => {
		expect(externalService(row({ engine: 'tesseract' }))).toBeNull();
		expect(externalService(row({ engine: 'local_model' }))).toBeNull();
		expect(externalService(row({ engine: 'azure' }))).toEqual({ engine: 'azure', provider: 'Microsoft Azure' });
		expect(externalService(row({ engine: 'openai', openaiPreset: 'gemini', openaiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' }))?.provider).toBe('Google Gemini');
		expect(externalService(row({ engine: 'openai', openaiPreset: 'custom', openaiBaseUrl: 'https://api.example.com/v1' }))?.provider).toBe('api.example.com');
		expect(externalService(row({ engine: 'openai', openaiPreset: 'ollama', openaiBaseUrl: 'http://192.168.1.20:11434/v1' }))).toBeNull();
		expect(externalService(row({ engine: 'openai', openaiPreset: 'llama_server', openaiBaseUrl: 'http://host.docker.internal:8080/v1' }))).toBeNull();
	});

	it('keeps the receipts of a user who asked for it on the server', () => {
		const external = configure({ engine: 'openai', consent: true });
		expect(userReceiptsLocalOnly(db, alice.id)).toBe(false);
		expect(planEngine(db, alice.id, external, box, incomplete)).toMatchObject({ run: true });
		setLocalOnly(true);
		expect(userReceiptsLocalOnly(db, alice.id)).toBe(true);
		expect(planEngine(db, alice.id, external, box, incomplete)).toEqual({ run: false, reason: 'local_only' });
		// An engine inside the home network is still allowed.
		const home = { ...external, openaiPreset: 'ollama', openaiBaseUrl: 'http://192.168.1.20:11434/v1' } as EngineSettingsRow;
		expect(planEngine(db, alice.id, home, box, incomplete)).toMatchObject({ run: true });
		setLocalOnly(false);
		expect(planEngine(db, alice.id, external, box, incomplete)).toMatchObject({ run: true });
	});

	it('shows the scan screen only the provider and the choice of the user', async () => {
		expect((await get('nope')).status).toBe(401);
		expect(await (await get(alice.session)).json()).toEqual({ external: null, localOnly: false });
		configure({ engine: 'azure', consent: true, azureEndpoint: 'https://groly.cognitiveservices.azure.com', keys: { azureKey: 'secret-azure-key-1234' } });
		setLocalOnly(true);
		const body = await (await get(alice.session)).json();
		expect(body).toEqual({ external: { provider: 'Microsoft Azure' }, localOnly: true });
		expect(JSON.stringify(body)).not.toMatch(/1234|cognitiveservices/u);
	});
});
