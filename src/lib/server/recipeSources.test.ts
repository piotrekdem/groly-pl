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

const dns = vi.hoisted(() => ({ answers: new Map<string, string>() }));
vi.mock('dns/promises', () => ({
	lookup: async (host: string) => {
		const address = dns.answers.get(host);
		if (!address) throw new Error('ENOTFOUND');
		return [{ address, family: address.includes(':') ? 6 : 4 }];
	}
}));

import { readFileSync } from 'node:fs';
import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { checkRecipeSourcePage, resetRecipeSourceChecksForTests } from './recipeSources';
import * as listRoute from '../../routes/api/recipe-sources/+server';
import * as itemRoute from '../../routes/api/recipe-sources/[id]/+server';
import * as checkRoute from '../../routes/api/recipe-sources/check/+server';

function event(session: string, method: string, body?: unknown, params: Record<string, string> = {}) {
	const url = new URL('/api/recipe-sources', 'http://localhost');
	return {
		params, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
const json = async (response: Response) => ({ status: response.status, body: response.status === 204 ? null : await response.json() });
const list = async (session: string) => (await json(await listRoute.GET(event(session, 'GET')))).body.sources as Array<{ id: string; name: string; url: string; locale: string }>;
const add = async (session: string, body: unknown) => json(await listRoute.POST(event(session, 'POST', body)));

let alice: string;
let bob: string;
beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	resetRecipeSourceChecksForTests();
	await createUser('alice', 'Password123');
	alice = (await login('alice', 'Password123'))!.sessionId;
	await createUser('bob', 'Password123');
	bob = (await login('bob', 'Password123'))!.sessionId;
});

describe('own recipe sites', () => {
	it('adds, lists, renames and removes a site of the signed-in person', async () => {
		const created = await add(alice, { name: ' Mój blog ', url: 'https://example.invalid/przepisy', locale: 'pl' });
		expect(created).toMatchObject({ status: 201, body: { name: 'Mój blog', url: 'https://example.invalid/przepisy', locale: 'pl' } });
		const id = created.body.id as string;
		expect((await list(alice)).map(source => source.name)).toEqual(['Mój blog']);
		const renamed = await json(await itemRoute.PATCH(event(alice, 'PATCH', { name: 'Blog', locale: 'fr' }, { id })));
		expect(renamed).toMatchObject({ status: 200, body: { id, name: 'Blog', locale: 'fr', url: 'https://example.invalid/przepisy' } });
		expect((await json(await itemRoute.DELETE(event(alice, 'DELETE', undefined, { id })))).status).toBe(204);
		expect(await list(alice)).toEqual([]);
	});

	it('refuses invalid sites with the wrong field, duplicates and more than 50', async () => {
		expect(await add(alice, { name: 'x', url: 'javascript:alert(1)', locale: 'pl' })).toMatchObject({ status: 400, body: { error: 'invalid_recipe_source', field: 'url' } });
		expect(await add(alice, { name: '', url: 'https://example.invalid', locale: 'pl' })).toMatchObject({ status: 400, body: { field: 'name' } });
		expect(await add(alice, { name: 'x', url: 'https://example.invalid', locale: 'es' })).toMatchObject({ status: 400, body: { field: 'locale' } });
		expect((await add(alice, { name: 'A', url: 'https://example.invalid/a', locale: 'pl' })).status).toBe(201);
		expect(await add(alice, { name: 'A again', url: 'https://example.invalid/a', locale: 'pl' })).toMatchObject({ status: 409, body: { error: 'recipe_source_exists' } });
		expect((await add(alice, { name: 'A in French', url: 'https://example.invalid/a', locale: 'fr' })).status).toBe(201);
		for (let index = 0; index < 48; index++) await add(alice, { name: `S${index}`, url: `https://example.invalid/${index}`, locale: 'en' });
		expect(await add(alice, { name: 'one too many', url: 'https://example.invalid/x', locale: 'en' })).toMatchObject({ status: 409, body: { error: 'recipe_source_limit' } });
	});

	it('keeps every account apart', async () => {
		const mine = await add(alice, { name: 'Alice', url: 'https://example.invalid/alice', locale: 'pl' });
		expect((await add(bob, { name: 'Bob', url: 'https://example.invalid/alice', locale: 'pl' })).status).toBe(201);
		expect((await list(bob)).map(source => source.name)).toEqual(['Bob']);
		const id = mine.body.id as string;
		expect((await json(await itemRoute.PATCH(event(bob, 'PATCH', { name: 'stolen' }, { id })))).status).toBe(404);
		expect((await json(await itemRoute.DELETE(event(bob, 'DELETE', undefined, { id })))).status).toBe(404);
		expect((await list(alice)).map(source => source.name)).toEqual(['Alice']);
		sqlite.prepare('DELETE FROM users WHERE username = ?').run('alice');
		expect((sqlite.prepare('SELECT COUNT(*) AS n FROM recipe_sources').get() as { n: number }).n).toBe(1);
	});

	it('needs a session', async () => {
		expect((await listRoute.GET(event('nope', 'GET'))).status).toBe(401);
		expect((await listRoute.POST(event('nope', 'POST', { name: 'x', url: 'https://example.invalid', locale: 'pl' }))).status).toBe(401);
		expect((await checkRoute.POST(event('nope', 'POST', { url: 'https://example.invalid' }))).status).toBe(401);
	});
});

describe('checking a page once', () => {
	const RECIPE = '<html><script type="application/ld+json">{"@type":"Recipe","name":"Pierogi ruskie","recipeIngredient":["500 g mąki"],"recipeInstructions":["Zagnieść ciasto."]}</script></html>';

	it('reports a recipe, a page without one and an unreachable page', async () => {
		expect(await checkRecipeSourcePage('https://example.invalid/pierogi', async () => ({ html: RECIPE, finalUrl: 'https://example.invalid/pierogi' }))).toEqual({ result: 'recipe', title: 'Pierogi ruskie' });
		expect(await checkRecipeSourcePage('https://example.invalid/', async () => ({ html: '<p>Hello</p>', finalUrl: 'https://example.invalid/' }))).toEqual({ result: 'page' });
		expect(await checkRecipeSourcePage('https://example.invalid/', async () => { throw new Error('HTTP_500'); })).toEqual({ result: 'unreachable' });
	});

	it('never requests local or private addresses, before or after DNS', async () => {
		const fetcher = vi.fn(async () => ({ html: RECIPE, finalUrl: 'x' }));
		for (const url of ['http://localhost/', 'http://127.0.0.1/', 'http://10.0.0.5/', 'http://[::1]/', 'http://router.local/', 'file:///etc/passwd', 'not a url', '']) {
			expect(await checkRecipeSourcePage(url, fetcher), url).toEqual({ result: 'blocked' });
		}
		expect(fetcher).not.toHaveBeenCalled();
		// A public-looking name that resolves to a private address is refused by the import guard.
		dns.answers.set('intranet.example.invalid', '192.168.1.10');
		expect(await checkRecipeSourcePage('http://intranet.example.invalid/recipe')).toEqual({ result: 'blocked' });
	});

	it('limits checks per account and stores nothing', async () => {
		for (let index = 0; index < 6; index++) expect((await checkRoute.POST(event(alice, 'POST', { url: 'http://127.0.0.1/' }))).status).toBe(200);
		expect((await checkRoute.POST(event(alice, 'POST', { url: 'http://127.0.0.1/' }))).status).toBe(429);
		expect((await checkRoute.POST(event(bob, 'POST', { url: 'http://127.0.0.1/' }))).status).toBe(200);
		expect(await list(alice)).toEqual([]);
	});
});

describe('migration', () => {
	it('adds only the recipe_sources table, generated by drizzle-kit, with its upgrade contract', () => {
		const sql = readFileSync(new URL('../db/migrations/0061_recipe_sources.sql', import.meta.url), 'utf8');
		expect(sql).toMatch(/^CREATE TABLE `recipe_sources`/);
		expect(sql).not.toMatch(/ALTER TABLE|DROP /);
		const columns = (sqlite.prepare("PRAGMA table_info('recipe_sources')").all() as Array<{ name: string }>).map(column => column.name);
		expect(columns).toEqual(['id', 'user_id', 'name', 'url', 'locale', 'created_at']);
		expect(readFileSync(new URL('../../../scripts/upgrade-comparison.mjs', import.meta.url), 'utf8')).toMatch(/recipe_sources: \[\]/);
	});
});
