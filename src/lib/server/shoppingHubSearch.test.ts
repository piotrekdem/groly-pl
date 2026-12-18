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
import { users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import * as productsRoute from '../../routes/api/shopping-hub/+server';
import * as searchRoute from '../../routes/api/shopping-hub/search/+server';

function event(session: string, path: string, body?: unknown) {
	const url = new URL(path, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

async function account(username: string) {
	const id = await createUser(username, 'Password123');
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}

const add = (session: string, name: string) => productsRoute.POST(event(session, '/api/shopping-hub', { name }));
const search = async (session: string, query: string) =>
	(await (await searchRoute.GET(event(session, `/api/shopping-hub/search?q=${encodeURIComponent(query)}`))).json()).products as Array<{ name: string }>;
const names = async (session: string) =>
	(await (await searchRoute.GET(event(session, '/api/shopping-hub/search?names=1'))).json()).names as string[];

let alice: { id: string; session: string };
let bob: { id: string; session: string };

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
});

describe('GET /api/shopping-hub/search', () => {
	it('finds products by inflected or unaccented spoken forms', async () => {
		await add(alice.session, 'Mleko');
		await add(alice.session, 'Mleko kokosowe');
		await add(alice.session, 'Masło');
		expect((await search(alice.session, 'mleka')).map(product => product.name)).toEqual(['Mleko', 'Mleko kokosowe']);
		expect((await search(alice.session, 'maslo')).map(product => product.name)).toEqual(['Masło']);
	});

	it('returns nothing for punctuation-only queries', async () => {
		await add(alice.session, 'Mleko');
		expect(await search(alice.session, '...')).toEqual([]);
	});

	it('names=1 lists only own names until another user consents to share the catalog', async () => {
		await add(alice.session, 'Sól i pieprz');
		await add(bob.session, 'Chleb żytni');
		expect(await names(alice.session)).toEqual(['Sól i pieprz']);
		db.update(users).set({ settings: JSON.stringify({ shoppingSharing: { catalog: { global: true } } }) }).where(eq(users.id, bob.id)).run();
		// Bob's product brings its automatic alternative names along.
		expect((await names(alice.session)).sort()).toEqual(['Chleb żytni', 'Pain de seigle', 'Roggenbrot', 'Rye bread', 'Sól i pieprz']);
	});
});
