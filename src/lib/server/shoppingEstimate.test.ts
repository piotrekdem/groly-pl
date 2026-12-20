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
import { items, listMembers, lists, users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import type { ShoppingSharingConsent } from '#lib/userSettingsTypes';
import type { EstimateLine as ServerEstimateLine } from '#lib/shoppingEstimateTypes';
import { sumMoney } from '#lib/shoppingMoney';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as estimateRoute from '../../routes/api/shopping-hub/estimate/+server';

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
const share = (owner: Account, sharing: ShoppingSharingConsent) =>
	db.update(users).set({ settings: JSON.stringify({ shoppingSharing: sharing }) }).where(eq(users.id, owner.id)).run();

type Line = { name: string; price?: number; quantity?: number; unit?: string | null; discount?: number };
const receipt = (who: Account, storeName: string | null, purchasedAt: number, currency: 'PLN' | 'EUR', lines: Line[]) =>
	receiptsRoute.POST(event(who.session, '/api/shopping-hub/receipts', 'POST', { storeName, purchasedAt, currency, items: lines }));

let itemCounter = 0;
function addItem(listId: string, name: string, quantityInfo: string | null = null, isChecked = false) {
	const id = `item-${++itemCounter}`;
	db.insert(items).values({ id, listId, name, quantityInfo, isChecked, createdAt: itemCounter, updatedAt: itemCounter }).run();
	return id;
}

async function estimate(who: Account, listId: string | null) {
	const response = await estimateRoute.GET(event(who.session, `/api/shopping-hub/estimate${listId === null ? '' : `?listId=${encodeURIComponent(listId)}`}`));
	return { status: response.status, body: await response.json() };
}
type EstimateLine = { name: string; status: string; cost: number | null; currency: string | null; match: { productName: string | null; approximate: boolean; sourceUsername: string | null } | null; price: Record<string, unknown> | null };
const lineOf = (body: { lines: EstimateLine[] }, name: string) => body.lines.find(line => line.name === name)!;

function keysDeep(value: unknown, found = new Set<string>()): Set<string> {
	if (Array.isArray(value)) value.forEach(entry => keysDeep(entry, found));
	else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) { found.add(key); keysDeep(entry, found); }
	return found;
}

const RECENT = Date.UTC(2026, 11, 10, 17, 30);
const OLDER = Date.UTC(2026, 10, 2, 9, 0);
const STALE = Date.UTC(2025, 0, 15, 12, 0);

let alice: Account;
let bob: Account;
let carol: Account;
const aliceList = 'list-alice';

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
	carol = await account('carol');
	db.insert(lists).values({ id: aliceList, name: 'Dom', ownerId: alice.id, kind: 'shopping', createdAt: 1, updatedAt: 1 }).run();
});

describe('GET /api/shopping-hub/estimate', () => {
	it('prices pieces, weights, volumes and packages from the last own price, with store and date', async () => {
		await receipt(alice, 'Lidl', RECENT, 'PLN', [
			{ name: 'Jabłka', price: 3.11, quantity: 1.25, unit: 'kg' },
			{ name: 'Mleko', price: 6.98, quantity: 2 },
			{ name: 'Makaron 500g', price: 2.7, quantity: 2 },
			{ name: 'Sok jabłkowy', price: 5.98, quantity: 2, unit: 'l' }
		]);
		addItem(aliceList, 'Jabłka', '1,5 kg');
		addItem(aliceList, 'Mleko', '3 szt.');
		addItem(aliceList, 'Makaron 500g', '1 kg');
		addItem(aliceList, 'Sok jabłkowy', '500 ml');
		addItem(aliceList, 'Mleko', null, true); // checked: not part of the estimate

		const { status, body } = await estimate(alice, aliceList);
		expect(status).toBe(200);
		expect(body.lines).toHaveLength(4);
		expect(lineOf(body, 'Jabłka')).toMatchObject({ status: 'priced', cost: 3.73, currency: 'PLN', quantity: { amount: 1500, base: 'g' } });
		expect(lineOf(body, 'Mleko')).toMatchObject({ status: 'priced', cost: 10.47 });
		expect(lineOf(body, 'Makaron 500g')).toMatchObject({ status: 'priced', cost: 2.7 });
		expect(lineOf(body, 'Sok jabłkowy')).toMatchObject({ status: 'priced', cost: 1.5 });
		expect(lineOf(body, 'Jabłka').price).toEqual({
			price: 3.11, quantity: 1.25, unit: 'kg', storeName: 'Lidl', currency: 'PLN', purchasedAt: RECENT,
			productName: 'Jabłka', sourceUsername: null, stale: false
		});
		expect(lineOf(body, 'Jabłka').match).toEqual({
			productName: 'Jabłka', approximate: false, sourceUsername: null, category: 'obst',
			names: { name: 'Jabłka', nameLocale: 'pl', names: [{ locale: 'fr', name: 'Pommes' }, { locale: 'en', name: 'Apples' }, { locale: 'de', name: 'Äpfel' }] }
		});
		expect(body.totals).toEqual([{ currency: 'PLN', total: 18.4, priced: 4, stale: 0, oldestPriceAt: RECENT, newestPriceAt: RECENT }]);
		expect(body.missing).toEqual({ no_price: 0, unit_mismatch: 0, unknown_quantity: 0 });
		expect(body.staleAfterMonths).toBe(12);
	});

	it('reports unit_mismatch, unknown_quantity and no_price instead of guessing', async () => {
		await receipt(alice, 'Lidl', RECENT, 'PLN', [{ name: 'Ziemniaki', price: 4.99, quantity: 2, unit: 'kg' }, { name: 'Chleb', price: 5.5 }]);
		addItem(aliceList, 'Ziemniaki', '3');
		addItem(aliceList, 'Chleb', 'na kanapki');
		addItem(aliceList, 'Szafran', '1 g');
		const { body } = await estimate(alice, aliceList);
		expect(lineOf(body, 'Ziemniaki')).toMatchObject({ status: 'unit_mismatch', cost: null, price: { storeName: 'Lidl', unit: 'kg' } });
		expect(lineOf(body, 'Chleb')).toMatchObject({ status: 'unknown_quantity', cost: null, price: { price: 5.5 } });
		expect(lineOf(body, 'Szafran')).toMatchObject({ status: 'no_price', cost: null, match: null, price: null });
		expect(body.missing).toEqual({ no_price: 1, unit_mismatch: 1, unknown_quantity: 1 });
		expect(body.totals).toEqual([]);
	});

	it('matches every name of a product: base name, alternative names in any language, word order and inflection', async () => {
		await receipt(alice, 'Auchan', RECENT, 'PLN', [{ name: 'Mieszanka do kutii', price: 12 }, { name: 'Mleko', price: 3.5 }]);
		const { products } = await (await hubRoute.GET(event(alice.session, '/api/shopping-hub'))).json();
		const mix = products.find((product: { name: string }) => product.name === 'Mieszanka do kutii');
		await namesRoute.PUT(event(alice.session, '/api/shopping-hub/names', 'PUT', { productId: mix.id, locale: 'de', name: 'Weizenmischung' }));
		await namesRoute.PUT(event(alice.session, '/api/shopping-hub/names', 'PUT', { productId: mix.id, locale: 'fr', name: 'Mélange pour koutia' }));
		addItem(aliceList, 'Weizenmischung');
		addItem(aliceList, 'mélange pour koutia', '2');
		addItem(aliceList, 'mleka', '2');
		const { body } = await estimate(alice, aliceList);
		expect(lineOf(body, 'Weizenmischung')).toMatchObject({ status: 'priced', cost: 12, match: { productName: 'Mieszanka do kutii', approximate: false } });
		expect(lineOf(body, 'mélange pour koutia')).toMatchObject({ status: 'priced', cost: 24 });
		expect(lineOf(body, 'mleka')).toMatchObject({ status: 'priced', cost: 7 });
	});

	it('uses the newest price, falls back to an older one that fits the quantity, and flags prices older than 12 months', async () => {
		await receipt(alice, 'Biedronka', STALE, 'PLN', [{ name: 'Masło', price: 5.99 }, { name: 'Ser żółty', price: 29.9, quantity: 1, unit: 'kg' }]);
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Ser żółty', price: 6.49, quantity: 1, unit: 'szt.' }]);
		addItem(aliceList, 'Masło');
		addItem(aliceList, 'Ser żółty', '300 g');
		const { body } = await estimate(alice, aliceList);
		expect(lineOf(body, 'Masło')).toMatchObject({ status: 'priced', cost: 5.99, price: { storeName: 'Biedronka', purchasedAt: STALE, stale: true } });
		// The newest price is per piece without a size; the older per-kg one prices 300 g.
		expect(lineOf(body, 'Ser żółty')).toMatchObject({ status: 'priced', cost: 8.97, price: { storeName: 'Biedronka', stale: true } });
		expect(body.totals).toEqual([{ currency: 'PLN', total: 14.96, priced: 2, stale: 2, oldestPriceAt: STALE, newestPriceAt: STALE }]);

		await receipt(alice, 'Lidl', RECENT, 'PLN', [{ name: 'Masło', price: 7.49 }]);
		const { body: later } = await estimate(alice, aliceList);
		expect(lineOf(later, 'Masło')).toMatchObject({ cost: 7.49, price: { storeName: 'Lidl', purchasedAt: RECENT, stale: false } });
		expect(later.totals[0]).toMatchObject({ stale: 1, oldestPriceAt: STALE, newestPriceAt: RECENT });
	});

	it('keeps PLN and EUR apart, without any exchange rate', async () => {
		await receipt(alice, 'Biedronka', RECENT, 'PLN', [{ name: 'Mleko', price: 3.49 }]);
		await receipt(alice, 'E.Leclerc', OLDER, 'EUR', [{ name: 'Beurre', price: 2.49 }, { name: 'Lait', price: 1.15 }]);
		addItem(aliceList, 'Mleko', '2');
		addItem(aliceList, 'Beurre', '2');
		const { body } = await estimate(alice, aliceList);
		expect(body.totals).toEqual([
			{ currency: 'EUR', total: 4.98, priced: 1, stale: 0, oldestPriceAt: OLDER, newestPriceAt: OLDER },
			{ currency: 'PLN', total: 6.98, priced: 1, stale: 0, oldestPriceAt: RECENT, newestPriceAt: RECENT }
		]);
		expect(lineOf(body, 'Beurre')).toMatchObject({ currency: 'EUR', price: { storeName: 'E.Leclerc' } });
	});
});

describe('estimate access and sharing', () => {
	beforeEach(async () => {
		await receipt(bob, 'Carrefour', RECENT, 'EUR', [{ name: 'Huile d\'olive', price: 8.9 }]);
		addItem(aliceList, 'Huile d\'olive');
	});

	it('ignores other users\' prices without their consent', async () => {
		const { body } = await estimate(alice, aliceList);
		expect(lineOf(body, 'Huile d\'olive')).toMatchObject({ status: 'no_price', match: null, price: null });
		share(bob, { catalog: { global: true } }); // catalog only: still no prices
		expect(lineOf((await estimate(alice, aliceList)).body, 'Huile d\'olive').status).toBe('no_price');
	});

	it('uses prices shared with everyone, marked with their owner, and returns no ids of other users', async () => {
		share(bob, { prices: { global: true } });
		const { body } = await estimate(alice, aliceList);
		expect(lineOf(body, 'Huile d\'olive')).toMatchObject({
			status: 'priced', cost: 8.9, currency: 'EUR',
			match: { productName: 'Huile d\'olive', approximate: false, sourceUsername: 'bob' },
			price: { storeName: 'Carrefour', purchasedAt: RECENT, sourceUsername: 'bob', stale: false }
		});
		const keys = keysDeep(body);
		for (const key of ['userId', 'productId', 'receiptId', 'id', 'createdAt', 'source']) expect(keys.has(key), key).toBe(false);
		expect(JSON.stringify(body)).not.toContain(bob.id);
	});

	it('uses prices shared with participants only for accepted members of this list', async () => {
		share(bob, { prices: { participants: true } });
		expect(lineOf((await estimate(alice, aliceList)).body, 'Huile d\'olive').status).toBe('no_price');
		db.insert(listMembers).values({ listId: aliceList, userId: bob.id, permission: 'write', status: 'pending' }).run();
		expect(lineOf((await estimate(alice, aliceList)).body, 'Huile d\'olive').status).toBe('no_price');
		db.update(listMembers).set({ status: 'accepted' }).where(eq(listMembers.userId, bob.id)).run();
		expect(lineOf((await estimate(alice, aliceList)).body, 'Huile d\'olive')).toMatchObject({ status: 'priced', match: { sourceUsername: 'bob' } });
	});

	it('prefers the own product over a shared one with the same name', async () => {
		share(bob, { prices: { global: true } });
		await receipt(alice, 'Lidl', OLDER, 'EUR', [{ name: 'Huile d\'olive', price: 7.5 }]);
		expect(lineOf((await estimate(alice, aliceList)).body, 'Huile d\'olive')).toMatchObject({ cost: 7.5, match: { sourceUsername: null }, price: { storeName: 'Lidl' } });
	});

	it('lets a member estimate with their own prices, and refuses everyone else', async () => {
		await receipt(carol, 'Aldi', RECENT, 'EUR', [{ name: 'Huile d\'olive', price: 6.99 }]);
		expect(await estimate(carol, aliceList)).toMatchObject({ status: 403, body: { error: 'forbidden' } });
		db.insert(listMembers).values({ listId: aliceList, userId: carol.id, permission: 'read', status: 'accepted' }).run();
		const { status, body } = await estimate(carol, aliceList);
		expect(status).toBe(200);
		// Carol's own price; Alice's catalog is not shared with her.
		expect(lineOf(body, 'Huile d\'olive')).toMatchObject({ cost: 6.99, price: { storeName: 'Aldi', sourceUsername: null } });
	});

	it('validates the list and requires a session', async () => {
		expect(await estimate(alice, null)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
		expect(await estimate(alice, 'missing')).toMatchObject({ status: 404, body: { error: 'list_not_found' } });
		db.insert(lists).values({ id: 'checklist', name: 'Packliste', ownerId: alice.id, kind: 'checklist', createdAt: 1, updatedAt: 1 }).run();
		expect(await estimate(alice, 'checklist')).toMatchObject({ status: 404, body: { error: 'list_not_found' } });
		const response = await estimateRoute.GET(event('no-session', `/api/shopping-hub/estimate?listId=${aliceList}`));
		expect(response.status).toBe(401);
	});

	it('stores nothing', async () => {
		const count = () => ['shopping_receipts', 'shopping_products', 'shopping_price_observations', 'items']
			.map(table => (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
		const before = count();
		await estimate(alice, aliceList);
		expect(count()).toEqual(before);
	});
});

describe('store comparison', () => {
	type Store = { storeName: string; totals: Array<{ currency: string; total: number }>; priced: number; missing: number; missingItemIds: string[]; complete: boolean; cheapest: boolean; stale: number; oldestPriceAt: number; newestPriceAt: number };
	const storeOf = (body: { stores: Store[] }, name: string) => body.stores.find(store => store.storeName === name)!;

	it('prices the whole list store by store and marks the cheapest complete basket', async () => {
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Mleko', price: 3.49 }, { name: 'Jabłka', price: 4.99, quantity: 1, unit: 'kg' }, { name: 'Chleb', price: 5.5 }]);
		await receipt(alice, 'Biedronka', RECENT, 'PLN', [{ name: 'Mleko', price: 3.29 }, { name: 'Jabłka', price: 5.49, quantity: 1, unit: 'kg' }, { name: 'Chleb', price: 4.99 }]);
		await receipt(alice, 'Żabka', RECENT, 'PLN', [{ name: 'Mleko', price: 4.49 }]);
		const milk = addItem(aliceList, 'Mleko', '2');
		const apples = addItem(aliceList, 'Jabłka', '2 kg');
		const bread = addItem(aliceList, 'Chleb');

		const { body } = await estimate(alice, aliceList);
		expect(body.stores.map((store: Store) => store.storeName)).toEqual(['Lidl', 'Biedronka', 'Żabka']);
		expect(storeOf(body, 'Lidl')).toEqual({
			storeName: 'Lidl', totals: [{ currency: 'PLN', total: 22.46 }], priced: 3, missing: 0, missingItemIds: [],
			complete: true, cheapest: true, stale: 0, oldestPriceAt: OLDER, newestPriceAt: OLDER
		});
		expect(storeOf(body, 'Biedronka')).toMatchObject({ totals: [{ currency: 'PLN', total: 22.55 }], complete: true, cheapest: false });
		// A partial basket is shown with what is missing and is never the cheapest.
		expect(storeOf(body, 'Żabka')).toMatchObject({ totals: [{ currency: 'PLN', total: 8.98 }], priced: 1, missing: 2, missingItemIds: [apples, bread], complete: false, cheapest: false });
		// The line estimate still uses the newest price of any store.
		expect(body.totals).toEqual([expect.objectContaining({ currency: 'PLN', total: 24.95 })]);
		expect(milk).toBeTruthy();
	});

	it('groups spellings of one store, uses its newest price per entry and leaves out prices without a store', async () => {
		await receipt(alice, 'E. LECLERC', OLDER, 'EUR', [{ name: 'Beurre', price: 2.19 }]);
		await receipt(alice, 'E.Leclerc', RECENT, 'EUR', [{ name: 'Beurre', price: 2.49 }]);
		await receipt(alice, null, RECENT, 'EUR', [{ name: 'Lait', price: 0.99 }]);
		addItem(aliceList, 'Beurre');
		addItem(aliceList, 'Lait');
		const { body } = await estimate(alice, aliceList);
		expect(body.stores).toHaveLength(1);
		expect(body.stores[0]).toMatchObject({ storeName: 'E.Leclerc', totals: [{ currency: 'EUR', total: 2.49 }], priced: 1, missing: 1, complete: false });
		expect(lineOf(body, 'Lait')).toMatchObject({ status: 'priced', price: { storeName: null } });
	});

	it('picks a store price that fits the quantity, and counts entries it cannot price as missing', async () => {
		await receipt(alice, 'Lidl', RECENT, 'PLN', [{ name: 'Ser żółty', price: 6.49, quantity: 1, unit: 'szt.' }]);
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Ser żółty', price: 29.9, quantity: 1, unit: 'kg' }]);
		await receipt(alice, 'Aldi', RECENT, 'PLN', [{ name: 'Ser żółty', price: 5.99, quantity: 1, unit: 'szt.' }]);
		const cheese = addItem(aliceList, 'Ser żółty', '300 g');
		addItem(aliceList, 'Pieprz', 'trochę');
		const { body } = await estimate(alice, aliceList);
		expect(storeOf(body, 'Lidl')).toMatchObject({ totals: [{ currency: 'PLN', total: 8.97 }], priced: 1, missing: 1 });
		expect(body.stores.find((store: Store) => store.storeName === 'Aldi')).toBeUndefined();
		expect(cheese).toBeTruthy();
	});

	it('keeps a store with prices in two currencies apart and never compares PLN with EUR', async () => {
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Mleko', price: 3.49 }]);
		await receipt(alice, 'Lidl', RECENT, 'EUR', [{ name: 'Masło', price: 2.49 }]);
		await receipt(alice, 'Carrefour', RECENT, 'EUR', [{ name: 'Mleko', price: 1.15 }, { name: 'Masło', price: 2.69 }]);
		await receipt(alice, 'Biedronka', RECENT, 'PLN', [{ name: 'Mleko', price: 3.29 }, { name: 'Masło', price: 7.99 }]);
		addItem(aliceList, 'Mleko');
		addItem(aliceList, 'Masło');
		const { body } = await estimate(alice, aliceList);
		expect(storeOf(body, 'Lidl')).toMatchObject({ totals: [{ currency: 'EUR', total: 2.49 }, { currency: 'PLN', total: 3.49 }], priced: 2, missing: 0, complete: false, cheapest: false });
		// Each complete basket is the cheapest of its own currency.
		expect(storeOf(body, 'Carrefour')).toMatchObject({ totals: [{ currency: 'EUR', total: 3.84 }], complete: true, cheapest: true });
		expect(storeOf(body, 'Biedronka')).toMatchObject({ totals: [{ currency: 'PLN', total: 11.28 }], complete: true, cheapest: true });
		expect(body.stores.map((store: Store) => store.storeName)).toEqual(['Carrefour', 'Biedronka', 'Lidl']);
	});

	it('flags stale store prices and limits the comparison to 8 stores', async () => {
		await receipt(alice, 'Stary Sklep', STALE, 'PLN', [{ name: 'Mleko', price: 2.99 }]);
		for (let index = 1; index <= 9; index++) await receipt(alice, `Sklep ${index}`, RECENT - index * 1000, 'PLN', [{ name: 'Mleko', price: 3 + index / 100 }]);
		addItem(aliceList, 'Mleko');
		const { body } = await estimate(alice, aliceList);
		expect(body.stores).toHaveLength(8);
		expect(body.stores.find((store: Store) => store.storeName === 'Stary Sklep')).toBeUndefined();
		expect(body.stores[0]).toMatchObject({ storeName: 'Sklep 1', cheapest: true, stale: 0 });

		await receipt(alice, 'Stary Sklep', STALE, 'PLN', [{ name: 'Chleb', price: 4 }]);
		addItem(aliceList, 'Chleb');
		const { body: withBread } = await estimate(alice, aliceList);
		expect(withBread.stores[0]).toMatchObject({ storeName: 'Stary Sklep', priced: 2, complete: true, cheapest: true, stale: 2, oldestPriceAt: STALE });
	});

	it('includes other users\' stores only with their price consent, without their ids', async () => {
		await receipt(bob, 'Netto', RECENT, 'PLN', [{ name: 'Mleko', price: 2.99 }]);
		addItem(aliceList, 'Mleko');
		expect((await estimate(alice, aliceList)).body.stores).toEqual([]);
		share(bob, { prices: { global: true } });
		const { body } = await estimate(alice, aliceList);
		expect(body.stores).toEqual([expect.objectContaining({ storeName: 'Netto', totals: [{ currency: 'PLN', total: 2.99 }], complete: true })]);
		expect(JSON.stringify(body.stores)).not.toContain(bob.id);
	});
});

// Stage 3 as a whole: one realistic basket through the estimate endpoint, checked
// against the rules every response has to keep, then the same list after changes.
describe('stage 3 end to end', () => {
	type Store = { storeName: string; totals: Array<{ currency: string; total: number }>; priced: number; missing: number; missingItemIds: string[]; complete: boolean; cheapest: boolean; stale: number };
	type Body = { lines: Array<ServerEstimateLine & { itemId: string; cost: number | null; currency: string | null }>; totals: Array<{ currency: string; total: number; priced: number; stale: number; oldestPriceAt: number; newestPriceAt: number }>; missing: Record<string, number>; stores: Store[]; staleAfterMonths: number };

	function expectConsistent(body: Body) {
		const priced = body.lines.filter(line => line.status === 'priced');
		// One sum per currency, equal to its priced entries; PLN and EUR never mixed.
		const currencies = [...new Set(priced.map(line => line.currency!))].sort();
		expect(body.totals.map(total => total.currency).sort()).toEqual(currencies);
		for (const total of body.totals) {
			const own = priced.filter(line => line.currency === total.currency);
			expect(total.priced).toBe(own.length);
			expect(total.total).toBe(sumMoney(own.map(line => line.cost!)));
			expect(total.stale).toBe(own.filter(line => line.price?.stale).length);
			expect(total.oldestPriceAt).toBe(Math.min(...own.map(line => Number(line.price!.purchasedAt))));
			expect(total.newestPriceAt).toBe(Math.max(...own.map(line => Number(line.price!.purchasedAt))));
		}
		for (const status of ['no_price', 'unit_mismatch', 'unknown_quantity'] as const) {
			expect(body.missing[status]).toBe(body.lines.filter(line => line.status === status).length);
		}
		for (const line of priced) expect(line.price).toEqual(expect.objectContaining({ storeName: expect.any(String), purchasedAt: expect.any(Number), stale: expect.any(Boolean) }));
		// Store coverage adds up; only a complete one-currency basket can be the cheapest,
		// and there is at most one cheapest per currency.
		for (const store of body.stores) {
			expect(store.priced + store.missing).toBe(body.lines.length);
			expect(store.missingItemIds).toHaveLength(store.missing);
			expect(store.complete).toBe(store.missing === 0 && store.totals.length === 1);
			if (store.cheapest) expect(store.complete).toBe(true);
		}
		const cheapest = body.stores.filter(store => store.cheapest);
		expect(new Set(cheapest.map(store => store.totals[0].currency)).size).toBe(cheapest.length);
		for (const winner of cheapest) {
			const rivals = body.stores.filter(store => store.complete && store.totals[0].currency === winner.totals[0].currency);
			expect(Math.min(...rivals.map(store => store.totals[0].total))).toBe(winner.totals[0].total);
		}
	}

	it('keeps sums, statuses, freshness and store coverage consistent for a mixed basket', async () => {
		await receipt(alice, 'Biedronka', RECENT, 'PLN', [
			{ name: 'Mleko', price: 3.29 }, { name: 'Chleb', price: 4.99 }, { name: 'Jabłka', price: 5.49, quantity: 1, unit: 'kg' }, { name: 'Ser żółty', price: 6.49, quantity: 1, unit: 'szt.' }
		]);
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Mleko', price: 3.19 }, { name: 'Chleb', price: 5.29 }, { name: 'Jabłka', price: 4.99, quantity: 1, unit: 'kg' }]);
		await receipt(alice, 'Auchan', STALE, 'PLN', [{ name: 'Kawa', price: 24.99 }]);
		await receipt(alice, 'E.Leclerc', OLDER, 'EUR', [{ name: 'Beurre', price: 2.35 }, { name: 'Mleko', price: 1.09 }]);
		await receipt(bob, 'Kaufland', RECENT, 'PLN', [{ name: 'Herbata', price: 9.99 }]);
		share(bob, { prices: { global: true } });

		addItem(aliceList, 'Lait', '2'); // the French name of the own product "Mleko"
		addItem(aliceList, 'Chleb');
		addItem(aliceList, 'Jabłka', '1,5 kg');
		addItem(aliceList, 'Ser żółty', '300 g'); // priced per piece only
		addItem(aliceList, 'Kawa'); // only a price older than 12 months
		addItem(aliceList, 'Beurre', '2'); // priced in EUR only
		addItem(aliceList, 'Herbata'); // shared by bob
		addItem(aliceList, 'Szafran'); // never bought
		addItem(aliceList, 'Jajka', 'kilka');
		await receipt(alice, 'Biedronka', OLDER, 'PLN', [{ name: 'Jajka', price: 8.99, quantity: 10, unit: 'szt.' }]);

		const { status, body } = await estimate(alice, aliceList) as { status: number; body: Body };
		expect(status).toBe(200);
		expectConsistent(body);
		expect(lineOf(body, 'Lait')).toMatchObject({ status: 'priced', cost: 6.58, currency: 'PLN', price: { storeName: 'Biedronka', stale: false } });
		expect(lineOf(body, 'Kawa')).toMatchObject({ status: 'priced', cost: 24.99, price: { storeName: 'Auchan', stale: true } });
		expect(lineOf(body, 'Beurre')).toMatchObject({ status: 'priced', cost: 4.7, currency: 'EUR' });
		expect(lineOf(body, 'Herbata')).toMatchObject({ status: 'priced', match: { sourceUsername: 'bob' } });
		expect(lineOf(body, 'Ser żółty').status).toBe('unit_mismatch');
		expect(lineOf(body, 'Szafran').status).toBe('no_price');
		expect(lineOf(body, 'Jajka').status).toBe('unknown_quantity');
		expect(body.totals.map(total => total.currency)).toEqual(['EUR', 'PLN']);
		expect(body.staleAfterMonths).toBe(12);
		// No store prices everything: every basket is partial, so none is the cheapest.
		expect(body.stores.some(store => store.cheapest)).toBe(false);
		for (const key of ['userId', 'productId', 'receiptId', 'ownerId']) expect(keysDeep(body).has(key)).toBe(false);
	});

	it('follows the list: checked entries leave the estimate, new prices complete a store', async () => {
		await receipt(alice, 'Biedronka', RECENT, 'PLN', [{ name: 'Mleko', price: 3.29 }, { name: 'Chleb', price: 4.99 }]);
		await receipt(alice, 'Lidl', OLDER, 'PLN', [{ name: 'Mleko', price: 3.19 }]);
		addItem(aliceList, 'Mleko', '2');
		const bread = addItem(aliceList, 'Chleb');

		let body = (await estimate(alice, aliceList)).body as Body;
		expectConsistent(body);
		expect(body.stores.find(store => store.storeName === 'Biedronka')).toMatchObject({ complete: true, cheapest: true });
		expect(body.stores.find(store => store.storeName === 'Lidl')).toMatchObject({ complete: false, cheapest: false, missingItemIds: [bread] });

		await receipt(alice, 'Lidl', RECENT, 'PLN', [{ name: 'Chleb', price: 4.49 }]);
		body = (await estimate(alice, aliceList)).body as Body;
		expectConsistent(body);
		expect(body.stores.find(store => store.storeName === 'Lidl')).toMatchObject({ complete: true, cheapest: true, totals: [{ currency: 'PLN', total: 10.87 }] });
		expect(body.stores.find(store => store.storeName === 'Biedronka')).toMatchObject({ complete: true, cheapest: false });

		db.update(items).set({ isChecked: true }).where(eq(items.id, bread)).run();
		body = (await estimate(alice, aliceList)).body as Body;
		expectConsistent(body);
		expect(body.lines.map(line => line.name)).toEqual(['Mleko']);
		expect(body.totals).toEqual([expect.objectContaining({ currency: 'PLN', total: 6.58, priced: 1 })]);
	});
});
