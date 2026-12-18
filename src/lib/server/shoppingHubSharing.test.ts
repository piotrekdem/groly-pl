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
import { listMembers, lists, users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import type { ShoppingSharingConsent } from '#lib/userSettingsTypes';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as sharedRoute from '../../routes/api/shopping-hub/shared/+server';
import * as searchRoute from '../../routes/api/shopping-hub/search/+server';
import * as syncRoute from '../../routes/api/shopping-hub/sync/+server';
import * as usersSearchRoute from '../../routes/api/users/search/+server';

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
const json = async (response: Response | Promise<Response>) => (await response).json();
const shared = (viewer: Account, listId = '') => json(sharedRoute.GET(event(viewer.session, `/api/shopping-hub/shared${listId ? `?listId=${listId}` : ''}`)));
const search = (viewer: Account, q: string, listId = '') => json(searchRoute.GET(event(viewer.session, `/api/shopping-hub/search?q=${encodeURIComponent(q)}${listId ? `&listId=${listId}` : ''}`)));

const FORBIDDEN_KEYS = ['userId', 'receiptId', 'productId', 'source', 'status', 'createdAt'];
function keysDeep(value: unknown, found = new Set<string>()): Set<string> {
	if (Array.isArray(value)) value.forEach(entry => keysDeep(entry, found));
	else if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) { found.add(key); keysDeep(entry, found); }
	return found;
}
const PRICE_KEYS = ['currency', 'price', 'productName', 'purchasedAt', 'quantity', 'sourceUsername', 'storeName', 'unit'];

let alice: Account;
let bob: Account;
let bobList: string;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
	bobList = 'list-bob';
	db.insert(lists).values({ id: bobList, name: 'Dom', ownerId: bob.id, kind: 'shopping', createdAt: 1, updatedAt: 1 }).run();
	// Bob's data: a receipt with two products, one of them later deleted (snapshot).
	await receiptsRoute.POST(event(bob.session, '/api/shopping-hub/receipts', 'POST', {
		storeName: 'Lidl', purchasedAt: Date.UTC(2026, 11, 1), currency: 'PLN',
		items: [{ name: 'Masło', price: 7.99 }, { name: 'Jogurt', price: 2.5 }]
	}));
	const { products } = await json(hubRoute.GET(event(bob.session, '/api/shopping-hub')));
	const jogurt = products.find((product: { name: string }) => product.name === 'Jogurt');
	await hubRoute.DELETE(event(bob.session, '/api/shopping-hub', 'DELETE', { id: jogurt.id }));
});

describe('GET /api/shopping-hub/shared', () => {
	it('returns only whitelisted fields, never other users\' ids', async () => {
		share(bob, { catalog: { global: true }, prices: { global: true }, history: { global: true }, receipts: { global: true } });
		const data = await shared(alice);
		const keys = keysDeep(data);
		for (const key of [...FORBIDDEN_KEYS, 'id']) expect(keys.has(key), key).toBe(false);
		expect(Object.keys(data.prices[0]).sort()).toEqual(PRICE_KEYS);
		expect(Object.keys(data.history[0]).sort()).toEqual(PRICE_KEYS);
		expect(Object.keys(data.receipts[0]).sort()).toEqual(['currency', 'itemCount', 'items', 'purchasedAt', 'sourceUsername', 'storeName', 'total']);
		expect(data.receipts[0].items.map((item: object) => Object.keys(item).sort())).toEqual([PRICE_KEYS, PRICE_KEYS]);
		expect(data.prices[0]).toMatchObject({ productName: 'Masło', price: 7.99, currency: 'PLN', sourceUsername: 'bob' });
		expect(data.products).toEqual([{
			name: 'Masło', nameLocale: 'pl', brand: null, unit: null, sourceUsername: 'bob', barcodes: [],
			names: [{ locale: 'fr', name: 'Beurre' }, { locale: 'en', name: 'Butter' }, { locale: 'de', name: 'Butter' }]
		}]);
	});

	it('hides product names next to history and receipts without catalog or prices consent', async () => {
		share(bob, { history: { global: true }, receipts: { global: true } });
		const data = await shared(alice);
		expect(data.prices).toEqual([]);
		expect(data.history.map((entry: { productName: string | null }) => entry.productName)).toEqual([null]);
		expect(data.receipts[0].items.map((item: { productName: string | null }) => item.productName)).toEqual([null, null]);
		share(bob, { history: { global: true }, receipts: { global: true }, prices: { global: true } });
		const named = await shared(alice);
		expect(named.history[0].productName).toBe('Masło');
		expect(named.receipts[0].items.map((item: { productName: string | null }) => item.productName).sort()).toEqual(['Jogurt', 'Masło']);
	});

	it('applies participant consent only to accepted members of the named list', async () => {
		share(bob, { prices: { participants: true } });
		expect((await shared(alice)).prices).toEqual([]);
		expect((await shared(alice, bobList)).prices === undefined).toBe(true); // not a member: 403 body
		db.insert(listMembers).values({ listId: bobList, userId: alice.id, status: 'pending' }).run();
		expect((await shared(alice, bobList)).error).toBe('forbidden');
		db.update(listMembers).set({ status: 'accepted' }).where(eq(listMembers.userId, alice.id)).run();
		expect((await shared(alice, bobList)).prices).toHaveLength(1);
	});

	it('without a list applies participant consent to people from all accepted shared lists', async () => {
		share(bob, { prices: { participants: true } });
		const carol = await account('carol');
		// Pending invitation: no participant access yet.
		db.insert(listMembers).values({ listId: bobList, userId: alice.id, status: 'pending' }).run();
		expect((await shared(alice)).prices).toEqual([]);
		db.update(listMembers).set({ status: 'accepted' }).where(eq(listMembers.userId, alice.id)).run();
		expect((await shared(alice)).prices).toHaveLength(1);
		expect((await shared(alice)).prices[0]).toMatchObject({ productName: 'Masło', sourceUsername: 'bob' });
		// The owner sees accepted members too; a stranger sees nothing.
		share(alice, { prices: { participants: true } });
		await receiptsRoute.POST(event(alice.session, '/api/shopping-hub/receipts', 'POST', {
			storeName: 'Biedronka', purchasedAt: Date.UTC(2026, 11, 2), currency: 'PLN', items: [{ name: 'Chleb', price: 4.5 }]
		}));
		expect((await shared(bob)).prices.map((price: { productName: string }) => price.productName)).toEqual(['Chleb']);
		expect((await shared(carol)).prices).toEqual([]);
		// A checklist shared with carol does not make her a shopping participant.
		db.insert(lists).values({ id: 'list-check', name: 'Pakowanie', ownerId: bob.id, kind: 'checklist', createdAt: 1, updatedAt: 1 }).run();
		db.insert(listMembers).values({ listId: 'list-check', userId: carol.id, status: 'accepted' }).run();
		expect((await shared(carol)).prices).toEqual([]);
	});
});

describe('GET /api/shopping-hub/search', () => {
	it('returns whitelisted prices and opaque ids for other users\' products', async () => {
		share(bob, { catalog: { global: true }, prices: { global: true } });
		await hubRoute.POST(event(alice.session, '/api/shopping-hub', 'POST', { name: 'Masło roślinne' }));
		const { products } = await search(alice, 'masło');
		const own = products.find((product: { isOwn: boolean }) => product.isOwn);
		const foreign = products.find((product: { isOwn: boolean }) => !product.isOwn);
		expect(own.id).not.toMatch(/^shared:/);
		expect(foreign.id).toMatch(/^shared:/);
		expect(foreign.sourceUsername).toBe('bob');
		expect(Object.keys(foreign.latestPrice).sort()).toEqual(PRICE_KEYS);
		for (const key of FORBIDDEN_KEYS) expect(keysDeep(products).has(key), key).toBe(false);
	});

	it('shows a catalog product without its price when only the catalog is shared', async () => {
		share(bob, { catalog: { global: true } });
		const { products } = await search(alice, 'masło');
		expect(products).toEqual([expect.objectContaining({ name: 'Masło', latestPrice: null })]);
	});
});

describe('/api/shopping-hub/sync', () => {
	const count = () => sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_products WHERE user_id = ?').get(alice.id) as { n: number };

	it('GET previews the import without writing; POST imports on request', async () => {
		share(bob, { catalog: { global: true } });
		expect(await json(syncRoute.GET(event(alice.session, '/api/shopping-hub/sync')))).toMatchObject({ synced: 1, matched: 0, dryRun: true });
		expect(count().n).toBe(0);
		expect(await json(syncRoute.POST(event(alice.session, '/api/shopping-hub/sync', 'POST', {})))).toMatchObject({ synced: 1, matched: 0 });
		expect(count().n).toBe(1);
		expect(await json(syncRoute.GET(event(alice.session, '/api/shopping-hub/sync')))).toMatchObject({ synced: 0, matched: 1 });
	});

	it('does not copy an EAN onto a product matched only by name', async () => {
		share(bob, { catalog: { global: true } });
		const { products } = await json(hubRoute.GET(event(bob.session, '/api/shopping-hub')));
		const { barcodesRoute } = { barcodesRoute: await import('../../routes/api/shopping-hub/barcodes/+server') };
		await barcodesRoute.POST(event(bob.session, '/api/shopping-hub/barcodes', 'POST', { productId: products[0].id, barcode: '5901234567890' }));
		await hubRoute.POST(event(alice.session, '/api/shopping-hub', 'POST', { name: 'Masło' }));
		expect(await json(syncRoute.POST(event(alice.session, '/api/shopping-hub/sync', 'POST', {})))).toMatchObject({ synced: 0, matched: 1, skippedBarcodes: 1 });
		const own = await json(hubRoute.GET(event(alice.session, '/api/shopping-hub')));
		expect(own.products[0].barcodes).toEqual([]);
	});
});

describe('GET /api/users/search', () => {
	const find = async (q: string) => (await json(usersSearchRoute.GET(event(alice.session, `/api/users/search?q=${encodeURIComponent(q)}`)))).users.map((user: { username: string }) => user.username);

	it('treats % and _ as literal characters', async () => {
		await createUser('carol', 'Password123');
		await createUser('50%off', 'Password123');
		await createUser('jan_kowalski', 'Password123');
		expect(await find('%%')).toEqual([]);
		expect(await find('__')).toEqual([]);
		expect(await find('0%')).toEqual(['50%off']);
		expect(await find('n_k')).toEqual(['jan_kowalski']);
		expect(await find('ca')).toEqual(['carol']);
		expect(await find('\\\\')).toEqual([]);
	});
});
