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

import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import * as productsRoute from '../../routes/api/shopping-hub/+server';
import * as barcodesRoute from '../../routes/api/shopping-hub/barcodes/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

function event(session: string | null, method: Method, body?: unknown) {
	const url = new URL('/api/shopping-hub', 'http://localhost');
	const cookies = new Map<string, string>(session ? [['session', session]] : []);
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : {
			method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
		}),
		cookies: { get: (key: string) => cookies.get(key), set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

async function session(username: string) {
	await createUser(username, 'Password123');
	return (await login(username, 'Password123'))!.sessionId;
}

const post = (s: string | null, body: unknown) => productsRoute.POST(event(s, 'POST', body));
const put = (s: string, body: unknown) => productsRoute.PUT(event(s, 'PUT', body));
const del = (s: string, body: unknown) => productsRoute.DELETE(event(s, 'DELETE', body));
const list = async (s: string) => (await productsRoute.GET(event(s, 'GET'))).json();

let alice: string;
let bob: string;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await session('alice');
	bob = await session('bob');
});

describe('POST /api/shopping-hub (products)', () => {
	it('requires a session', async () => {
		expect((await post(null, { name: 'Mleko' })).status).toBe(401);
	});

	it('creates a product with a valid EAN and lists the code', async () => {
		const response = await post(alice, { name: 'Mleko 3,2%', barcode: '5901234123457', unit: '1 l' });
		expect(response.status).toBe(201);
		const created = await response.json();
		expect(created).toMatchObject({ name: 'Mleko 3,2%', barcode: '5901234123457', barcodes: ['5901234123457'] });
		const { products } = await list(alice);
		expect(products).toHaveLength(1);
		expect(products[0].barcodes).toEqual(['5901234123457']);
	});

	it.each(['12345678', '12345678901234'])('accepts EAN length boundary %s', async barcode => {
		expect((await post(alice, { name: `Produkt ${barcode}`, barcode })).status).toBe(201);
	});

	it.each([
		['too short', { name: 'Mleko', barcode: '1234567' }],
		['too long', { name: 'Mleko', barcode: '123456789012345' }],
		['letters', { name: 'Mleko', barcode: '59012ABC23457' }],
		['literal backslash d', { name: 'Mleko', barcode: String.raw`\d\d\d\d\d\d\d\d` }],
		['non-string barcode', { name: 'Mleko', barcode: 5901234123457 }],
		['missing name', { barcode: '5901234123457' }],
		['blank name', { name: '   ' }],
		['name too long', { name: 'x'.repeat(161) }],
		['array body', [{ name: 'Mleko' }]]
	])('rejects %s', async (_label, body) => {
		const response = await post(alice, body);
		expect(response.status).toBe(400);
	});

	it('returns the existing product for a known EAN instead of creating a duplicate', async () => {
		const first = await (await post(alice, { name: 'Masło extra', barcode: '5900820000011' })).json();
		const second = await post(alice, { name: 'Zupełnie inna nazwa', barcode: '5900820000011' });
		expect(second.status).toBe(200);
		expect(await second.json()).toMatchObject({ id: first.id, matched: true });
		expect((await list(alice)).products).toHaveLength(1);
	});

	it('keeps catalogs of different users separate, even for the same EAN', async () => {
		const own = await (await post(alice, { name: 'Chleb żytni', barcode: '5901111111111' })).json();
		const foreign = await post(bob, { name: 'Chleb żytni', barcode: '5901111111111' });
		expect(foreign.status).toBe(201);
		expect((await foreign.json()).id).not.toBe(own.id);
		expect((await list(alice)).products.map((p: { id: string }) => p.id)).toEqual([own.id]);
	});
});

describe('PUT /api/shopping-hub (products)', () => {
	it('updates own product and records a price', async () => {
		const product = await (await post(alice, { name: 'Ser' })).json();
		const response = await put(alice, { id: product.id, name: 'Ser żółty', price: '4,99', storeName: 'Lidl' });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ name: 'Ser żółty', priceAdded: true });
		const [saved] = (await list(alice)).products;
		expect(saved.name).toBe('Ser żółty');
		expect(saved.latestPrice).toMatchObject({ price: 4.99, storeName: 'Lidl' });
	});

	it("does not touch another user's product", async () => {
		const product = await (await post(alice, { name: 'Ser' })).json();
		expect((await put(bob, { id: product.id, name: 'Przejęty' })).status).toBe(404);
		expect((await list(alice)).products[0].name).toBe('Ser');
	});

	it.each([
		['zero price', { price: 0 }],
		['negative price', { price: -1 }],
		['text price', { price: 'abc' }],
		['blank name', { name: ' ' }],
		['invalid date', { purchasedAt: 'yesterday' }]
	])('rejects %s', async (_label, patch) => {
		const product = await (await post(alice, { name: 'Ser' })).json();
		expect((await put(alice, { id: product.id, name: 'Ser', ...patch })).status).toBe(400);
	});
});

describe('DELETE /api/shopping-hub (products)', () => {
	it("does not delete another user's product", async () => {
		const product = await (await post(alice, { name: 'Jajka' })).json();
		expect((await del(bob, { id: product.id })).status).toBe(404);
		expect((await list(alice)).products).toHaveLength(1);
	});

	it('requires an id', async () => {
		expect((await del(alice, {})).status).toBe(400);
	});

	it('keeps receipt lines as snapshots after the product is deleted', async () => {
		const receipt = await receiptsRoute.POST(event(alice, 'POST', {
			storeName: 'Biedronka', purchasedAt: Date.UTC(2026, 11, 18, 10, 30), items: [{ name: 'Jajka', price: 7.5, quantity: 10 }]
		}));
		expect(receipt.status).toBe(201);
		const [product] = (await list(alice)).products;
		expect((await del(alice, { id: product.id })).status).toBe(200);
		const hub = await list(alice);
		expect(hub.products).toHaveLength(0);
		expect(hub.receipts[0].items).toEqual([expect.objectContaining({ productName: 'Jajka', price: 7.5, quantity: 10, productId: null })]);
	});
});

describe('POST /api/shopping-hub/barcodes', () => {
	const assign = (s: string, body: unknown) => barcodesRoute.POST(event(s, 'POST', body));

	it('adds a second EAN to the same product', async () => {
		const product = await (await post(alice, { name: 'Woda', barcode: '5900000000001' })).json();
		expect((await assign(alice, { productId: product.id, barcode: '5900000000002' })).status).toBe(200);
		expect((await list(alice)).products[0].barcodes.sort()).toEqual(['5900000000001', '5900000000002']);
	});

	it('returns 409 when the EAN belongs to another own product', async () => {
		await post(alice, { name: 'Woda', barcode: '5900000000001' });
		const other = await (await post(alice, { name: 'Sok' })).json();
		expect((await assign(alice, { productId: other.id, barcode: '5900000000001' })).status).toBe(409);
	});

	it("cannot attach a code to another user's product", async () => {
		const product = await (await post(alice, { name: 'Woda' })).json();
		expect((await assign(bob, { productId: product.id, barcode: '5900000000001' })).status).toBe(404);
	});
});
