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
import { shoppingProductNames, shoppingProducts, users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as linkRoute from '../../routes/api/shopping-hub/catalog-link/+server';
import { catalogUnitFor, checkCatalog, linkCatalogProduct } from './shoppingCatalogLink';

function event(session: string | null, path: string, method = 'GET', body?: unknown) {
	const url = new URL(path, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session ?? undefined : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

type Account = { id: string; session: string };
async function account(username: string): Promise<Account> {
	const id = await createUser(username, 'Password123');
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}

async function addProduct(who: Account, name: string, nameLocale = 'pl') {
	const response = await hubRoute.POST(event(who.session, '/api/shopping-hub', 'POST', { name, nameLocale }));
	expect(response.status).toBe(201);
	return (await response.json()) as { id: string; name: string };
}
async function check(who: Account | null, name: string) {
	const response = await linkRoute.GET(event(who?.session ?? null, `/api/shopping-hub/catalog-link?name=${encodeURIComponent(name)}`));
	return { status: response.status, body: await response.json() };
}
async function link(who: Account | null, body: unknown) {
	const response = await linkRoute.POST(event(who?.session ?? null, '/api/shopping-hub/catalog-link', 'POST', body));
	return { status: response.status, body: await response.json() };
}
const productsOf = (who: Account) => db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, who.id)).all();
const namesOf = (productId: string) => db.select().from(shoppingProductNames).where(eq(shoppingProductNames.productId, productId)).all();

let alice: Account;
let bob: Account;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
});

describe('confident match', () => {
	it('reuses the product found by its base name, an alternative name or another word form', async () => {
		const milk = await addProduct(alice, 'Mleko');
		const tomatoes = await addProduct(alice, 'Pomidory malinowe');
		for (const [name, product] of [['mleko', milk], ['Lait', milk], ['Milch', milk], ['malinowe  pomidory', tomatoes]] as const) {
			expect((await check(alice, name)).body).toEqual({ state: 'exact', product: { id: product.id, name: product.name } });
			const result = await link(alice, { name, locale: 'pl' });
			expect(result.status).toBe(200);
			expect(result.body).toMatchObject({ state: 'linked', created: false, product: { id: product.id } });
		}
		expect(productsOf(alice)).toHaveLength(2);
	});

	it('links instead of duplicating when the same product was created in the meantime', async () => {
		const first = await link(alice, { name: 'Kefir', locale: 'pl' });
		expect(first.status).toBe(201);
		const again = await link(alice, { name: 'kefir', locale: 'pl', decision: 'new' });
		expect(again.body).toMatchObject({ state: 'linked', product: { id: first.body.product.id } });
		// The regular catalog endpoint reports the duplicate; the list link reuses it.
		const conflict = await hubRoute.POST(event(alice.session, '/api/shopping-hub', 'POST', { name: 'Kefir' }));
		expect(conflict.status).toBe(409);
		expect(productsOf(alice)).toHaveLength(1);
	});
});

describe('uncertain likeness', () => {
	it('offers candidates and writes nothing on its own', async () => {
		const coconut = await addProduct(alice, 'Mleko kokosowe');
		const checked = await check(alice, 'Mleko');
		expect(checked.body).toEqual({ state: 'similar', candidates: [{ id: coconut.id, name: 'Mleko kokosowe' }] });
		const auto = await link(alice, { name: 'Mleko', locale: 'pl' });
		expect(auto.status).toBe(200);
		expect(auto.body).toEqual({ state: 'similar', candidates: [{ id: coconut.id, name: 'Mleko kokosowe' }], created: false });
		expect(productsOf(alice)).toHaveLength(1);
	});

	it('finds near-identical spellings through the careful matcher', async () => {
		const tomatoes = await addProduct(alice, 'Pomidory malinowe');
		expect(checkCatalog(alice.id, 'Pomidorry malinowe')).toEqual({ state: 'similar', candidates: [{ id: tomatoes.id, name: 'Pomidory malinowe' }] });
	});

	it('links the chosen candidate without creating anything', async () => {
		const coconut = await addProduct(alice, 'Mleko kokosowe');
		const chosen = await link(alice, { name: 'Mleko', decision: { productId: coconut.id } });
		expect(chosen.body).toEqual({ state: 'linked', product: { id: coconut.id, name: 'Mleko kokosowe' }, created: false });
		expect(productsOf(alice)).toHaveLength(1);
	});

	it('creates a separate product when the user asks for a new one', async () => {
		await addProduct(alice, 'Mleko kokosowe');
		const created = await link(alice, { name: 'Mleko', locale: 'pl', decision: 'new' });
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({ state: 'created', created: true, product: { name: 'Mleko' } });
		expect(productsOf(alice).map(product => product.name).sort()).toEqual(['Mleko', 'Mleko kokosowe']);
	});
});

describe('no match', () => {
	it('creates a permanent product with the app language and automatic translations', async () => {
		const created = await link(alice, { name: '  Mleko ', quantityInfo: '2 l', locale: 'pl' });
		expect(created.status).toBe(201);
		const [product] = productsOf(alice);
		expect(product).toMatchObject({ id: created.body.product.id, name: 'Mleko', nameLocale: 'pl', unit: 'l', brand: null });
		const names = namesOf(product.id);
		expect(names.every(row => row.source === 'auto' && row.userId === alice.id)).toBe(true);
		expect(Object.fromEntries(names.map(row => [row.locale, row.name]))).toEqual({ fr: 'Lait', en: 'Milk', de: 'Milch' });
	});

	it('takes the language from the request or from the user settings', async () => {
		const french = await link(alice, { name: 'Pommes', locale: 'fr' });
		const [apples] = productsOf(alice).filter(product => product.id === french.body.product.id);
		expect(apples.nameLocale).toBe('fr');
		expect(namesOf(apples.id).map(row => row.locale).sort()).not.toContain('fr');

		db.update(users).set({ settings: JSON.stringify({ lang: 'de' }) }).where(eq(users.id, bob.id)).run();
		const german = await link(bob, { name: 'Butter', quantityInfo: '250 g' });
		expect(productsOf(bob)[0]).toMatchObject({ id: german.body.product.id, nameLocale: 'de', unit: 'kg' });
	});

	it('keeps units only for weighed and poured entries', () => {
		expect(catalogUnitFor('1,5 kg')).toBe('kg');
		expect(catalogUnitFor('500 g')).toBe('kg');
		expect(catalogUnitFor('0,5 l')).toBe('l');
		expect(catalogUnitFor('3 szt.')).toBeNull();
		expect(catalogUnitFor(null)).toBeNull();
	});
});

describe('user isolation and validation', () => {
	it('never matches or links another user\'s products', async () => {
		const bobs = await addProduct(bob, 'Mleko');
		expect((await check(alice, 'Mleko')).body).toEqual({ state: 'none' });
		expect((await link(alice, { name: 'Mleko', decision: { productId: bobs.id } })).status).toBe(404);
		const created = await link(alice, { name: 'Mleko', locale: 'pl' });
		expect(created.status).toBe(201);
		expect(created.body.product.id).not.toBe(bobs.id);
		expect(productsOf(bob)).toHaveLength(1);
		expect(namesOf(bobs.id).every(row => row.userId === bob.id)).toBe(true);
		expect(linkCatalogProduct(bob.id, { name: 'x', locale: 'pl', decision: { productId: created.body.product.id } })).toBeNull();
	});

	it('requires a session and valid input', async () => {
		expect((await check(null, 'Mleko')).status).toBe(401);
		expect((await link(null, { name: 'Mleko' })).status).toBe(401);
		expect((await check(alice, '  ')).body.error).toBe('invalid_product');
		expect((await link(alice, { name: 'x'.repeat(161) })).body.error).toBe('invalid_product');
		expect((await link(alice, { name: 'Mleko', locale: 'it' })).body.error).toBe('invalid_name_locale');
		expect((await link(alice, { name: 'Mleko', decision: 'merge' })).body.error).toBe('invalid_request');
		expect((await link(alice, { name: 'Mleko', quantityInfo: 5 })).body.error).toBe('invalid_request');
		expect(productsOf(alice)).toHaveLength(0);
	});
});
