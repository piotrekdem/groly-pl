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

import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import * as setupRoute from '../../../routes/api/admin/receipt-engine/setup/+server';
import { load as panelLoad } from '../../../routes/einstellungen/admin/odczyt-paragonow/+page.server';
import { auditLog, receiptSetupPending } from './settings';

const event = (session: string, body: unknown) => {
	const url = new URL('/api/admin/receipt-engine/setup', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} }, getClientAddress: () => '127.0.0.1'
	} as never;
};

let admin: string;
let member: string;
beforeEach(async () => {
	sqlite.exec('DELETE FROM users; DELETE FROM app_meta; DELETE FROM receipt_engine_audit');
	await createUser('admin', 'Password123', 'admin');
	await createUser('member', 'Password123');
	admin = (await login('admin', 'Password123'))!.sessionId;
	member = (await login('member', 'Password123'))!.sessionId;
});

describe('first setup of receipt reading', () => {
	it('finishes with one click on the basic engine, for admins only', async () => {
		expect(receiptSetupPending(db)).toBe(true);
		expect((await setupRoute.POST(event(member, { engine: 'tesseract' }))).status).toBe(403);
		expect((await setupRoute.POST(event(admin, { engine: 'gpt' }))).status).toBe(400);
		const response = await setupRoute.POST(event(admin, { engine: 'tesseract' }));
		expect(await response.json()).toEqual({ ok: true, next: '/' });
		expect(receiptSetupPending(db)).toBe(false);
		expect(auditLog(db)[0]).toMatchObject({ action: 'setup_confirmed', detail: { engine: 'tesseract' } });
	});

	it('sends another engine on to the panel with its card selected', async () => {
		expect(await (await setupRoute.POST(event(admin, { engine: 'azure' }))).json()).toEqual({ ok: true, next: '/einstellungen/admin/odczyt-paragonow?engine=azure' });
		const data = panelLoad({ url: new URL('http://localhost/einstellungen/admin/odczyt-paragonow?engine=azure') } as never) as Record<string, any>;
		expect(data).toMatchObject({ engine: 'azure', settings: { engine: 'tesseract', azureKey: { mask: null } }, memory: { enough: expect.any(Boolean) } });
		expect((panelLoad({ url: new URL('http://localhost/x?engine=bogus') } as never) as Record<string, any>).engine).toBeNull();
	});
});
