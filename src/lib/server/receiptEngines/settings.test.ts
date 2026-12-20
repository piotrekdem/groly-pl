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

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { SecretBox, secretBox, setSecretBox } from '#lib/server/secretBox';
import { setEngineResolver } from './network';
import * as route from '../../../routes/api/admin/receipt-engine/+server';
import * as rotateRoute from '../../../routes/api/admin/receipt-engine/rotate-key/+server';
import {
	auditLog, engineUrlSyntax, monthlyUsage, openKey, readLocalThreads, pruneUsage, readEngineSettings, recordUsage, usageDay, userDailyUsage, validateEngineSettings, withinLimits
} from './settings';

const KEY = 'azure-secret-key-0123456789wxyz';
function event(session: string | null, method: string, body?: unknown, pathname = '/api/admin/receipt-engine') {
	const url = new URL(pathname, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session ?? undefined : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

let admin: { id: string; session: string };
let member: { id: string; session: string };
let dataDirectory: string;
const put = async (body: unknown, who = admin) => {
	const response = await route.PUT(event(who.session, 'PUT', body));
	return { status: response.status, body: await response.json() };
};
const get = async (who: { session: string } | null = admin) => {
	const response = await route.GET(event(who?.session ?? null, 'GET'));
	return { status: response.status, body: await response.json() };
};

beforeEach(async () => {
	sqlite.exec('DELETE FROM users; DELETE FROM receipt_engine_settings; DELETE FROM receipt_engine_audit; DELETE FROM app_meta');
	const adminId = await createUser('admin', 'Password123', 'admin');
	const memberId = await createUser('member', 'Password123');
	admin = { id: adminId, session: (await login('admin', 'Password123'))!.sessionId };
	member = { id: memberId, session: (await login('member', 'Password123'))!.sessionId };
	dataDirectory = mkdtempSync(path.join(tmpdir(), 'groly-engine-'));
	process.env.DATABASE_URL = path.join(dataDirectory, 'groly.db');
	setSecretBox(new SecretBox([randomBytes(32)], randomBytes(16)));
	// No network in tests: every name answers with one public address
	setEngineResolver(async () => [{ address: '93.184.216.34', family: 4 }]);
});
afterEach(() => {
	rmSync(dataDirectory, { recursive: true, force: true });
	delete process.env.DATABASE_URL;
	setSecretBox(null);
	setEngineResolver(null);
});

describe('receipt engine settings API', () => {
	it('is for administrators only, checked on the server', async () => {
		expect((await get(null)).status).toBe(401);
		expect((await get(member)).status).toBe(403);
		expect((await put({ engine: 'azure' }, member)).status).toBe(403);
		expect((await rotateRoute.POST(event(member.session, 'POST', undefined, '/api/admin/receipt-engine/rotate-key'))).status).toBe(403);
		expect(readEngineSettings(db).engine).toBe('tesseract');
	});

	it('starts with the built-in engine, "only when needed", and no keys', async () => {
		const { status, body } = await get();
		expect(status).toBe(200);
		expect(body.settings).toMatchObject({ engine: 'tesseract', mode: 'when_needed', consent: false, azureKey: { mask: null, setAt: null, unreadable: false } });
		expect(body.usage.azure).toEqual({ requests: 0, successes: 0, failures: 0, fallbacks: 0 });
		expect(body.audit).toEqual([]);
	});

	it('stores a key sealed, answers with its mask only, and logs the change without the value', async () => {
		const { status, body } = await put({ engine: 'azure', consent: true, azureEndpoint: 'https://groly.cognitiveservices.azure.com/', azureKey: KEY });
		expect(status).toBe(200);
		expect(body.settings).toMatchObject({ engine: 'azure', consent: true, azureEndpoint: 'https://groly.cognitiveservices.azure.com', azureKey: { mask: '••••wxyz', unreadable: false } });
		const raw = JSON.stringify(sqlite.prepare('SELECT * FROM receipt_engine_settings').all()) + JSON.stringify(sqlite.prepare('SELECT * FROM receipt_engine_audit').all());
		expect(raw).not.toContain(KEY);
		expect(JSON.stringify((await get()).body)).not.toContain(KEY);
		expect(openKey(readEngineSettings(db), 'azureKey', secretBox())).toBe(KEY);
		const { audit } = (await get()).body;
		expect(audit).toEqual([expect.objectContaining({ action: 'settings_changed', userId: admin.id, detail: expect.objectContaining({ azureKey: 'changed', engine: 'azure', consent: true }) })]);
	});

	it('keeps a key on an empty field and removes it only when asked', async () => {
		await put({ engine: 'azure', consent: true, azureKey: KEY });
		await put({ azureKey: '', mode: 'always' });
		expect((await get()).body.settings.azureKey.mask).toBe('••••wxyz');
		await put({ removeKeys: ['azureKey'] });
		expect((await get()).body.settings.azureKey).toEqual({ mask: null, setAt: null, unreadable: false });
		expect((await get()).body.audit[0].detail).toEqual({ azureKey: 'removed' });
	});

	it('needs the consent to send photos before a sending engine is active', async () => {
		expect((await put({ engine: 'openai' })).body).toEqual({ error: 'consent_required', field: 'consent' });
		expect((await put({ engine: 'local_model' })).status).toBe(200);
		await put({ engine: 'openai', consent: true });
		expect((await put({ consent: false })).body.error).toBe('consent_required');
	});

	it('refuses malformed fields and unknown ones', async () => {
		for (const body of [{ engine: 'gpt' }, { mode: 'sometimes' }, { consent: 'yes' }, { azureEndpoint: 'ftp://x' }, { azureEndpoint: 'https://user:pw@x.example' },
			{ openaiBaseUrl: 'https://x.example/v1#a' }, { openaiModel: 'gpt 4' }, { monthlyLimit: 0 }, { userDailyLimit: 1.5 }, { azureKey: 'line\nbreak' },
			{ removeKeys: ['password'] }, { apiKey: 'x' }, [], null]) {
			const { status, body: answer } = await put(body);
			expect(status, JSON.stringify(body)).toBe(400);
			expect(answer.error).toBe('invalid_settings');
		}
		expect(validateEngineSettings({ azureKey: KEY, removeKeys: ['azureKey'] })).toMatchObject({ ok: false, field: 'removeKeys' });
		expect(engineUrlSyntax('http://192.168.1.20:11434/v1/')).toBe('http://192.168.1.20:11434/v1');
	});

	it('keeps the CPU threads of the local model without a column of its own, and logs the change', async () => {
		expect((await get()).body.threads).toEqual({ value: null, default: expect.any(Number) });
		for (const bad of [0, 65, 2.5, '4']) expect((await put({ localThreads: bad })).status, String(bad)).toBe(400);
		expect((await put({ localThreads: 3 })).body.threads.value).toBe(3);
		expect(readLocalThreads(db)).toBe(3);
		expect(auditLog(db)[0]).toMatchObject({ action: 'settings_changed', detail: { localThreads: 3 } });
		expect((await put({ localThreads: null })).body.threads.value).toBeNull();
		expect(auditLog(db)[0]).toMatchObject({ detail: { localThreads: 'default' } });
	});

	it('checks engine addresses against the network policy on save', async () => {
		expect(await put({ azureEndpoint: 'http://169.254.169.254/' })).toEqual({ status: 400, body: { error: 'blocked_address', field: 'azureEndpoint' } });
		expect(await put({ openaiBaseUrl: 'http://2130706433/v1' })).toMatchObject({ status: 400, body: { field: 'openaiBaseUrl' } });
		expect(await put({ openaiBaseUrl: 'http://api.example/v1' })).toEqual({ status: 400, body: { error: 'http_needs_private', field: 'openaiBaseUrl' } });
		expect(await put({ openaiBaseUrl: 'http://127.0.0.1:11434/v1' })).toEqual({ status: 400, body: { error: 'loopback_not_allowed', field: 'openaiBaseUrl' } });
		expect((await put({ openaiBaseUrl: 'http://127.0.0.1:11434/v1', allowLoopback: true })).status).toBe(200);
		// Switching loopback off again would leave a refused address behind
		expect(await put({ allowLoopback: false })).toEqual({ status: 400, body: { error: 'loopback_not_allowed', field: 'openaiBaseUrl' } });
		expect((await put({ openaiBaseUrl: 'https://api.example/v1', allowLoopback: false })).status).toBe(200);
		expect((await put({ openaiBaseUrl: 'http://192.168.1.20:11434/v1' })).status).toBe(200);
	});

	it('shows a key that no longer opens (database restored without its key file)', async () => {
		await put({ engine: 'azure', consent: true, azureKey: KEY });
		setSecretBox(new SecretBox([randomBytes(32)], randomBytes(16)));
		expect((await get()).body.settings.azureKey).toMatchObject({ mask: null, unreadable: true });
		expect(openKey(readEngineSettings(db), 'azureKey', secretBox())).toBeNull();
	});

	it('rotates the master key and re-seals every key', async () => {
		await put({ engine: 'openai', consent: true, openaiKey: KEY });
		const before = secretBox()!.kid;
		// The current box must come from the key file the rotation reads.
		const { initSecretBox } = await import('#lib/server/secretBox');
		const meta = { get: (key: string) => (sqlite.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null, set: (key: string, value: string) => { sqlite.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)').run(key, value); } };
		initSecretBox(process.env.DATABASE_URL!, meta, undefined);
		await put({ openaiKey: KEY });
		const response = await rotateRoute.POST(event(admin.session, 'POST', undefined, '/api/admin/receipt-engine/rotate-key'));
		expect(response.status).toBe(200);
		const answer = await response.json();
		expect(answer).toMatchObject({ ok: true, resealed: ['openaiKey'], removed: [] });
		expect(answer.kid).not.toBe(before);
		expect(openKey(readEngineSettings(db), 'openaiKey', secretBox())).toBe(KEY);
		expect(readdirSync(path.join(dataDirectory, 'secrets')).sort()).toHaveLength(2);
		expect((await get()).body.audit[0]).toMatchObject({ action: 'key_rotated' });
	});
});

describe('usage and limits', () => {
	it('counts requests per day, engine and user, and stops at the limits', () => {
		const now = new Date(2026, 11, 20, 12).getTime();
		recordUsage(db, 'azure', admin.id, 'success', now);
		recordUsage(db, 'azure', admin.id, 'fallback', now);
		recordUsage(db, 'azure', member.id, 'failure', now);
		recordUsage(db, 'azure', member.id, 'success', new Date(2026, 10, 30).getTime());
		expect(monthlyUsage(db, 'azure', now)).toEqual({ requests: 3, successes: 1, failures: 1, fallbacks: 1 });
		expect(userDailyUsage(db, 'azure', admin.id, now)).toBe(2);
		const row = { ...readEngineSettings(db), monthlyLimit: 3 };
		expect(withinLimits(db, row, 'azure', member.id, now)).toEqual({ ok: false, reason: 'monthly_limit' });
		expect(withinLimits(db, { ...row, monthlyLimit: 10, userDailyLimit: 2 }, 'azure', admin.id, now)).toEqual({ ok: false, reason: 'daily_limit' });
		expect(withinLimits(db, { ...row, monthlyLimit: 10, userDailyLimit: 2 }, 'azure', member.id, now)).toEqual({ ok: true });
		expect(usageDay(now)).toBe('2026-12-20');
		pruneUsage(db, new Date(2027, 1, 2).getTime());
		expect(monthlyUsage(db, 'azure', now).requests).toBe(0);
	});
});
