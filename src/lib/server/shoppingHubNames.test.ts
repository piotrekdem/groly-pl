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
import { and, eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as searchRoute from '../../routes/api/shopping-hub/search/+server';
import * as mergeRoute from '../../routes/api/shopping-hub/merge/+server';
import * as displayNamesRoute from '../../routes/api/shopping-hub/display-names/+server';
import { listMembers, lists } from '#lib/db/schema';
import { buildDisplayNameIndex, resolveItemDisplayName } from '#lib/productNames/display';
import { catalogNameKey } from '#lib/shoppingVoiceParser';

function event(session: string, path: string, method = 'GET', body?: unknown) {
	const url = new URL(path, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

type Account = { id: string; session: string };
async function account(username: string): Promise<Account> {
	const id = await createUser(username, 'Password123');
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}

const call = async (response: Response | Promise<Response>) => {
	const result = await response;
	return { status: result.status, body: await result.json() };
};
const create = (who: Account, body: Record<string, unknown>) => call(hubRoute.POST(event(who.session, '/api/shopping-hub', 'POST', body)));
const update = (who: Account, body: Record<string, unknown>) => call(hubRoute.PUT(event(who.session, '/api/shopping-hub', 'PUT', body)));
const hub = async (who: Account) => (await call(hubRoute.GET(event(who.session, '/api/shopping-hub')))).body;
const setName = (who: Account, body: Record<string, unknown>) => call(namesRoute.PUT(event(who.session, '/api/shopping-hub/names', 'PUT', body)));
const resetName = (who: Account, body: Record<string, unknown>) => call(namesRoute.DELETE(event(who.session, '/api/shopping-hub/names', 'DELETE', body)));
const search = async (who: Account, q: string, lang = '') =>
	(await call(searchRoute.GET(event(who.session, `/api/shopping-hub/search?q=${encodeURIComponent(q)}${lang ? `&lang=${lang}` : ''}`)))).body.products;
const rowsOf = (productId: string) => db.select().from(shoppingProductNames).where(eq(shoppingProductNames.productId, productId)).all();
const namesOf = (productId: string) => Object.fromEntries(rowsOf(productId).map(row => [row.locale, `${row.name} (${row.source})`]));

let alice: Account;
let bob: Account;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
});

describe('alternative product names', () => {
	it('creates automatic names for the other languages on one product card', async () => {
		const { status, body } = await create(alice, { name: 'Mleko', barcode: '5900000000001' });
		expect(status).toBe(201);
		expect(body.nameLocale).toBe('pl');
		expect(body.names).toEqual([
			{ locale: 'fr', name: 'Lait', source: 'auto' },
			{ locale: 'en', name: 'Milk', source: 'auto' },
			{ locale: 'de', name: 'Milch', source: 'auto' }
		]);
		// The same EAN and the same price history whatever the language.
		await call(receiptsRoute.POST(event(alice.session, '/api/shopping-hub/receipts', 'POST', {
			storeName: 'Carrefour', purchasedAt: Date.UTC(2026, 11, 1), currency: 'EUR', items: [{ name: 'Lait', price: 1.2 }]
		})));
		const data = await hub(alice);
		expect(data.products).toHaveLength(1);
		expect(data.products[0]).toMatchObject({ id: body.id, barcodes: ['5900000000001'] });
		expect(data.products[0].priceHistory.map((price: { price: number }) => price.price)).toEqual([1.2]);
	});

	it('refuses a new product whose name is another product\'s alternative name', async () => {
		const milk = await create(alice, { name: 'Mleko' });
		const duplicate = await create(alice, { name: 'Milk' });
		expect(duplicate.status).toBe(409);
		expect(duplicate.body).toMatchObject({ error: 'duplicate_product_name', productId: milk.body.id, productName: 'Mleko' });
	});

	it('editing the base name rewrites automatic names in place and keeps manual ones', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		expect((await setName(alice, { productId: product.id, locale: 'fr', name: 'Lait cru' })).status).toBe(200);
		const before = rowsOf(product.id);
		const edited = await update(alice, { id: product.id, name: 'Masło' });
		expect(edited.status).toBe(200);
		expect(edited.body.id).toBe(product.id);
		expect(namesOf(product.id)).toEqual({ fr: 'Lait cru (manual)', en: 'Butter (auto)', de: 'Butter (auto)' });
		// No duplicate rows: the automatic rows kept their ids.
		const after = rowsOf(product.id);
		expect(after).toHaveLength(3);
		expect(after.find(row => row.locale === 'en')!.id).toBe(before.find(row => row.locale === 'en')!.id);
		expect(db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, alice.id)).all()).toHaveLength(1);
	});

	it('removes automatic names the dictionary cannot make for the new base name', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		await update(alice, { id: product.id, name: 'Mleko Łaciate' });
		expect(rowsOf(product.id)).toEqual([]);
	});

	it('changing the base language drops the row of the new base language', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		await update(alice, { id: product.id, name: 'Milk', nameLocale: 'en' });
		expect(namesOf(product.id)).toEqual({ pl: 'Mleko (auto)', fr: 'Lait (auto)', de: 'Milch (auto)' });
	});

	it('checks alternative names for conflicts with the brand rule of products', async () => {
		await create(alice, { name: 'Ser', brand: 'Mlekovita' });
		const { body: other } = await create(alice, { name: 'Ser kozi', brand: 'Mlekovita' });
		const conflict = await setName(alice, { productId: other.id, locale: 'fr', name: 'Fromage' });
		expect(conflict.status).toBe(409);
		expect(conflict.body.error).toBe('duplicate_product_name');
		// Another brand is another product, exactly as when adding a product.
		const { body: foreign } = await create(alice, { name: 'Ser kozi', brand: 'Président' });
		expect((await setName(alice, { productId: foreign.id, locale: 'fr', name: 'Fromage' })).status).toBe(200);
	});

	it('validates the language and renames the product in its base language', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		expect((await setName(alice, { productId: product.id, locale: 'es', name: 'Leche' })).body.error).toBe('invalid_name_locale');
		expect((await create(alice, { name: 'Chleb', nameLocale: 'it' })).body.error).toBe('invalid_name_locale');
		// The Polish field of a Polish product, e.g. corrected from the French interface.
		const renamed = await setName(alice, { productId: product.id, locale: 'pl', name: 'Ser' });
		expect(renamed.status).toBe(200);
		expect(renamed.body).toMatchObject({ name: 'Ser' });
		// The automatic names follow the new base name.
		expect(renamed.body.names).toContainEqual({ locale: 'fr', name: 'Fromage', source: 'auto' });
		expect((await setName(alice, { productId: product.id, locale: 'pl', name: 'Ser' })).status).toBe(200);
	});

	it('resetting a manual name brings the automatic one back', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		await setName(alice, { productId: product.id, locale: 'en', name: 'Fresh farm milk' });
		const reset = await resetName(alice, { productId: product.id, locale: 'en' });
		expect(reset.body.names).toContainEqual({ locale: 'en', name: 'Milk', source: 'auto' });
	});

	it('limits names to the product owner', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		expect((await setName(bob, { productId: product.id, locale: 'en', name: 'Stolen' })).status).toBe(404);
		expect((await resetName(bob, { productId: product.id, locale: 'en' })).status).toBe(404);
		expect(await search(bob, 'lait')).toEqual([]);
		expect(namesOf(product.id).en).toBe('Milk (auto)');
	});

	it('finds a product by any language and shows the name in the app language', async () => {
		await create(alice, { name: 'Mleko' });
		await create(alice, { name: 'Mleko Łaciate' });
		const fr = await search(alice, 'lait', 'fr');
		expect(fr.map((product: { name: string; displayName: string }) => [product.name, product.displayName])).toEqual([['Mleko', 'Lait']]);
		expect((await search(alice, 'milch', 'pl'))[0].displayName).toBe('Mleko');
		// No translation: the base name is shown.
		expect((await search(alice, 'laciate', 'fr'))[0].displayName).toBe('Mleko Łaciate');
	});

	it('merging moves manual names and the source name into free languages', async () => {
		const { body: target } = await create(alice, { name: 'Mleko' });
		const { body: source } = await create(alice, { name: 'Lait cru', nameLocale: 'fr' });
		const merged = await call(mergeRoute.POST(event(alice.session, '/api/shopping-hub/merge', 'POST', { sourceId: source.id, targetId: target.id })));
		expect(merged.status).toBe(200);
		expect(namesOf(target.id)).toEqual({ fr: 'Lait cru (manual)', en: 'Milk (auto)', de: 'Milch (auto)' });
		expect(rowsOf(source.id)).toEqual([]);
	});
});

describe('lazy fill on GET /api/shopping-hub', () => {
	const legacy = (userId: string, id: string, name: string) =>
		db.insert(shoppingProducts).values({ id, userId, name, brand: null, barcode: null, unit: null, createdAt: 1, updatedAt: 1 }).run();

	function countWrites() {
		sqlite.exec(`
			CREATE TEMP TABLE IF NOT EXISTS name_writes (n INTEGER);
			DELETE FROM name_writes;
			CREATE TEMP TRIGGER IF NOT EXISTS names_ins AFTER INSERT ON shopping_product_names BEGIN INSERT INTO name_writes VALUES (1); END;
			CREATE TEMP TRIGGER IF NOT EXISTS names_upd AFTER UPDATE ON shopping_product_names BEGIN INSERT INTO name_writes VALUES (1); END;
			CREATE TEMP TRIGGER IF NOT EXISTS names_del AFTER DELETE ON shopping_product_names BEGIN INSERT INTO name_writes VALUES (1); END;
			CREATE TEMP TRIGGER IF NOT EXISTS products_upd AFTER UPDATE ON shopping_products BEGIN INSERT INTO name_writes VALUES (1); END;
		`);
		return () => (sqlite.prepare('SELECT count(*) AS n FROM name_writes').get() as { n: number }).n;
	}

	it('fills old products once and writes nothing on the next reads', async () => {
		db.update(users).set({ settings: JSON.stringify({ lang: 'fr' }) }).where(eq(users.id, alice.id)).run();
		legacy(alice.id, 'p-old', 'Masło');
		legacy(alice.id, 'p-unknown', 'Pierogi ruskie');
		const writes = countWrites();
		const first = await hub(alice);
		expect(writes()).toBeGreaterThan(0);
		const masło = first.products.find((product: { id: string }) => product.id === 'p-old');
		expect(masło).toMatchObject({ nameLocale: 'pl', updatedAt: 1 });
		expect(masło.names.map((name: { name: string }) => name.name)).toEqual(['Beurre', 'Butter', 'Butter']);
		// Unknown to the dictionary: the app language becomes the base language.
		expect(first.products.find((product: { id: string }) => product.id === 'p-unknown')).toMatchObject({ nameLocale: 'fr', names: [] });

		const afterFirst = writes();
		await hub(alice);
		await hub(alice);
		expect(writes()).toBe(afterFirst);
	});

	it('rebuilds only automatic names from an older dictionary version', async () => {
		const { body: product } = await create(alice, { name: 'Mleko' });
		await setName(alice, { productId: product.id, locale: 'fr', name: 'Lait cru' });
		db.update(shoppingProductNames).set({ dictionaryVersion: 0, name: 'Old' })
			.where(and(eq(shoppingProductNames.productId, product.id), eq(shoppingProductNames.locale, 'en'))).run();
		db.update(shoppingProductNames).set({ dictionaryVersion: 0 })
			.where(and(eq(shoppingProductNames.productId, product.id), eq(shoppingProductNames.locale, 'fr'))).run();
		await hub(alice);
		expect(namesOf(product.id)).toEqual({ fr: 'Lait cru (manual)', en: 'Milk (auto)', de: 'Milch (auto)' });
		const writes = countWrites();
		await hub(alice);
		expect(writes()).toBe(0);
	});
});

describe('GET /api/shopping-hub/display-names (shared list in PL and FR)', () => {
	const entries = async (who: Account, listId: string) => call(displayNamesRoute.GET(event(who.session, `/api/shopping-hub/display-names?listId=${listId}`)));
	const shownTo = async (who: Account, listId: string, itemName: string, locale: string) => {
		const { body } = await entries(who, listId);
		return resolveItemDisplayName(buildDisplayNameIndex(body.entries, catalogNameKey), itemName, locale, catalogNameKey);
	};

	beforeEach(async () => {
		db.update(users).set({ settings: JSON.stringify({ lang: 'pl' }) }).where(eq(users.id, alice.id)).run();
		db.update(users).set({ settings: JSON.stringify({ lang: 'fr' }) }).where(eq(users.id, bob.id)).run();
		db.insert(lists).values({ id: 'list-home', name: 'Dom', ownerId: alice.id, kind: 'shopping', createdAt: 1, updatedAt: 1 }).run();
		db.insert(listMembers).values({ listId: 'list-home', userId: bob.id, status: 'accepted' }).run();
		await create(alice, { name: 'Mleko' });
	});

	it('shows "Lait" as "Mleko" to the Polish owner from her own catalog', async () => {
		expect(await shownTo(alice, 'list-home', 'Lait', 'pl')).toBe('Mleko');
	});

	it('shows "Mleko" as "Lait" to the French member once the owner shares her catalog with participants', async () => {
		// No consent: no product of hers is sent; the local dictionary alone still translates the word.
		expect((await entries(bob, 'list-home')).body.entries).toEqual([]);
		expect(await shownTo(bob, 'list-home', 'Mleko', 'fr')).toBe('Lait');
		expect(await shownTo(bob, 'list-home', 'Mleko Łaciate', 'fr')).toBe('Mleko Łaciate');
		db.update(users).set({ settings: JSON.stringify({ lang: 'pl', shoppingSharing: { catalog: { participants: true } } }) }).where(eq(users.id, alice.id)).run();
		expect(await shownTo(bob, 'list-home', 'Mleko', 'fr')).toBe('Lait');
		// Consent for prices also allows product names, as everywhere else.
		db.update(users).set({ settings: JSON.stringify({ lang: 'pl', shoppingSharing: { prices: { participants: true } } }) }).where(eq(users.id, alice.id)).run();
		expect(await shownTo(bob, 'list-home', 'Mleko', 'fr')).toBe('Lait');
	});

	it('returns names only and refuses people outside the list', async () => {
		db.update(users).set({ settings: JSON.stringify({ shoppingSharing: { catalog: { participants: true } } }) }).where(eq(users.id, alice.id)).run();
		const { body } = await entries(bob, 'list-home');
		expect(body.entries).toEqual([{ name: 'Mleko', nameLocale: 'pl', names: [
			{ locale: 'fr', name: 'Lait' }, { locale: 'en', name: 'Milk' }, { locale: 'de', name: 'Milch' }
		], category: 'milch', categorySource: 'auto' }]);
		const carol = await account('carol');
		expect((await entries(carol, 'list-home')).status).toBe(403);
		db.update(listMembers).set({ status: 'pending' }).where(eq(listMembers.userId, bob.id)).run();
		expect((await entries(bob, 'list-home')).status).toBe(403);
	});
});
