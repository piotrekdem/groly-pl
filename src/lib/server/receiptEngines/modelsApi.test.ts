import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import * as modelsRoute from '../../../routes/api/admin/receipt-engine/models/+server';
import * as downloadRoute from '../../../routes/api/admin/receipt-engine/models/download/+server';
import { modelDownloaded, resetModelDownloads } from './modelAdmin';
import { MODEL_CATALOG } from './modelCatalog';
import { auditLog, readEngineSettings, saveEngineSettings } from './settings';

let dataDir: string;
let admin: { id: string; session: string };
let member: string;
const event = (session: string, method: string, query = '', body?: unknown) => {
	const url = new URL(`/api/admin/receipt-engine/models${query}`, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} }, getClientAddress: () => '127.0.0.1'
	} as never;
};

beforeEach(async () => {
	sqlite.exec('DELETE FROM users; DELETE FROM receipt_engine_settings; DELETE FROM receipt_engine_audit');
	dataDir = mkdtempSync(path.join(tmpdir(), 'groly-models-api-'));
	process.env.DATABASE_URL = path.join(dataDir, 'groly.db');
	mkdirSync(path.join(dataDir, 'models'));
	writeFileSync(path.join(dataDir, 'models', 'own.gguf'), 'model');
	writeFileSync(path.join(dataDir, 'models', 'mmproj-own.gguf'), 'mmproj');
	const id = await createUser('admin', 'Password123', 'admin');
	admin = { id, session: (await login('admin', 'Password123'))!.sessionId };
	await createUser('member', 'Password123');
	member = (await login('member', 'Password123'))!.sessionId;
	resetModelDownloads();
});
afterEach(() => { rmSync(dataDir, { recursive: true, force: true }); delete process.env.DATABASE_URL; });

describe('models API', () => {
	it('is for administrators only', async () => {
		expect((await modelsRoute.GET(event(member, 'GET'))).status).toBe(403);
		expect((await modelsRoute.DELETE(event(member, 'DELETE', '?name=own.gguf'))).status).toBe(403);
		expect((await downloadRoute.POST(event(member, 'POST', '', { id: MODEL_CATALOG[0].id }))).status).toBe(403);
	});

	it('lists the catalog and the files with checksums, and refuses unknown models', async () => {
		const body = await (await modelsRoute.GET(event(admin.session, 'GET', '?hash=1'))).json();
		expect(body.catalog.map((entry: { id: string; installed: boolean }) => [entry.id, entry.installed])).toEqual(MODEL_CATALOG.map(entry => [entry.id, false]));
		expect(body.files.map((file: { name: string; role: string; catalogId: string | null; sha256: string }) => [file.name, file.role, file.catalogId, file.sha256.length]))
			.toEqual([['mmproj-own.gguf', 'mmproj', null, 64], ['own.gguf', 'model', null, 64]]);
		expect((await downloadRoute.POST(event(admin.session, 'POST', '', { id: 'nope' }))).status).toBe(400);
	});

	it('deletes a file and unsets a chosen pair that used it', async () => {
		saveEngineSettings(db, admin.id, { keys: {}, removeKeys: [], localModel: 'own.gguf:mmproj-own.gguf' }, null);
		expect((await modelsRoute.DELETE(event(admin.session, 'DELETE', '?name=../groly.db'))).status).toBe(404);
		const response = await modelsRoute.DELETE(event(admin.session, 'DELETE', '?name=own.gguf'));
		expect((await response.json()).files.map((file: { name: string }) => file.name)).toEqual(['mmproj-own.gguf']);
		expect(readEngineSettings(db).localModel).toBeNull();
		expect(auditLog(db).map(entry => entry.action)).toContain('model_deleted');
	});

	it('chooses a downloaded pair when none was chosen', () => {
		modelDownloaded(MODEL_CATALOG[0], admin.id);
		expect(readEngineSettings(db).localModel).toBe(`${MODEL_CATALOG[0].files[0].name}:${MODEL_CATALOG[0].files[1].name}`);
		modelDownloaded(MODEL_CATALOG[1], admin.id);
		expect(readEngineSettings(db).localModel).toContain(MODEL_CATALOG[0].files[0].name);
	});
});
