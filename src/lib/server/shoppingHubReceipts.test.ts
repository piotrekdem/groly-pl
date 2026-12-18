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
import { unitPrice } from '#lib/shoppingMoney';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as receiptRoute from '../../routes/api/shopping-hub/receipts/[id]/+server';

function event(session: string, method: string, body?: unknown, params: Record<string, string> = {}) {
	const url = new URL('/api/shopping-hub/receipts', 'http://localhost');
	return {
		params, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

let session: string;
const purchasedAt = Date.UTC(2026, 11, 18, 17, 45);
const hub = async () => (await hubRoute.GET(event(session, 'GET'))).json();
const createReceipt = (body: Record<string, unknown>) => receiptsRoute.POST(event(session, 'POST', { storeName: 'Lidl', purchasedAt, ...body }));

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	await createUser('alice', 'Password123');
	session = (await login('alice', 'Password123'))!.sessionId;
});

describe('receipt totals and currency', () => {
	it('rounds the total to cents (0.1 + 0.2)', async () => {
		const response = await createReceipt({ currency: 'PLN', items: [{ name: 'Guma', price: 0.1 }, { name: 'Lizak', price: 0.2 }] });
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({ total: 0.3, currency: 'PLN' });
		const { receipts } = await hub();
		expect(receipts[0]).toMatchObject({ total: 0.3, currency: 'PLN' });
		expect(receipts[0].items.every((line: { currency: string }) => line.currency === 'PLN')).toBe(true);
	});

	it('stores a weighed line so that the unit price uses the real quantity', async () => {
		await createReceipt({ currency: 'PLN', items: [{ name: 'Ser żółty', price: 7, quantity: 0.35, unit: 'kg' }] });
		const { products } = await hub();
		const latest = products[0].latestPrice;
		expect(latest).toMatchObject({ price: 7, quantity: 0.35, unit: 'kg', currency: 'PLN' });
		expect(unitPrice(latest.price, latest.quantity)).toBeCloseTo(20, 10);
	});

	it('keeps EUR as the default for clients that send no currency', async () => {
		expect(await (await createReceipt({ items: [{ name: 'Pain', price: 1.2 }] })).json()).toMatchObject({ currency: 'EUR' });
	});

	it.each(['USD', 'zł', 1])('rejects unsupported currency %s', async currency => {
		expect((await createReceipt({ currency, items: [{ name: 'Pain', price: 1.2 }] })).status).toBe(400);
	});

	it('edits keep the receipt currency unless a new one is sent', async () => {
		const { receiptId } = await (await createReceipt({ currency: 'PLN', items: [{ name: 'Chleb', price: 4.5 }] })).json();
		const put = (body: Record<string, unknown>) => receiptRoute.PUT(event(session, 'PUT', { storeName: 'Lidl', purchasedAt, ...body }, { id: receiptId }));
		expect(await (await put({ items: [{ name: 'Chleb', price: 4.555 }, { name: 'Masło', price: 0.1 }] })).json()).toMatchObject({ total: 4.66, currency: 'PLN' });
		expect(await (await put({ currency: 'EUR', items: [{ name: 'Chleb', price: 1 }] })).json()).toMatchObject({ currency: 'EUR' });
		expect((await put({ currency: 'GBP', items: [{ name: 'Chleb', price: 1 }] })).status).toBe(400);
		const { receipts } = await hub();
		expect(receipts[0]).toMatchObject({ currency: 'EUR', total: 1 });
		expect(receipts[0].items[0]).toMatchObject({ currency: 'EUR', price: 1 });
	});

	it('records a manual product price in the chosen currency', async () => {
		const product = await (await hubRoute.POST(event(session, 'POST', { name: 'Kawa' }))).json();
		expect((await hubRoute.PUT(event(session, 'PUT', { id: product.id, name: 'Kawa', price: '24,999', currency: 'pln' }))).status).toBe(200);
		expect((await hub()).products[0].latestPrice).toMatchObject({ price: 25, currency: 'PLN' });
		expect((await hubRoute.PUT(event(session, 'PUT', { id: product.id, name: 'Kawa', price: '5', currency: 'CHF' }))).status).toBe(400);
	});
});
