import { readFileSync } from 'node:fs';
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
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import { buildPreview, guessMapping, portablePayload, readPortableFile } from '#lib/receipts/portability';

// GDPR art. 20 export -> preview -> saved receipts, end to end through the real
// receipts API, with each account kept apart.

function event(session: string, method: string, body?: unknown) {
	const url = new URL('/api/shopping-hub/receipts', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

const fixture = (name: string) => readFileSync(new URL(`../receipts/fixtures/${name}`, import.meta.url), 'utf8');
type Hub = { receipts: { id: string; storeName: string; receiptNumber: string | null; total: number; currency: string; source: string; items: { name: string; price: number }[] }[] };
const hub = async (session: string): Promise<Hub> => (await hubRoute.GET(event(session, 'GET'))).json();

let alice: string;
let bob: string;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	await createUser('alice', 'Password123');
	alice = (await login('alice', 'Password123'))!.sessionId;
	await createUser('bob', 'Password123');
	bob = (await login('bob', 'Password123'))!.sessionId;
});

async function importFile(session: string, name: string) {
	const table = readPortableFile(fixture(name), name);
	const preview = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'PLN', stored: (await hub(session)).receipts.map(receipt => ({ ...receipt, purchasedAt: 0 })) });
	const results = [];
	for (const receipt of preview.receipts) {
		const response = await receiptsRoute.POST(event(session, 'POST', await portablePayload(receipt)));
		results.push({ status: response.status, ...(await response.json()) });
	}
	return results;
}

describe('importing a data-portability export', () => {
	it('saves the previewed receipts for the signed-in user only, as source "import"', async () => {
		const saved = await importFile(alice, 'portability-export.csv');
		expect(saved.map(result => [result.status, result.itemCount, result.total])).toEqual([[201, 3, 15.57], [201, 1, 7.99]]);
		const mine = await hub(alice);
		expect(mine.receipts.map(receipt => [receipt.storeName, receipt.receiptNumber, receipt.total, receipt.currency, receipt.source])).toEqual([
			['Sklep Przykładowy 002', '0002/2026', 7.99, 'PLN', 'import'],
			['Sklep Przykładowy 001', '0001/2026', 15.57, 'PLN', 'import']
		]);
		expect((await hub(bob)).receipts).toEqual([]);
	});

	it('saves nothing new when the same export is imported again', async () => {
		await importFile(alice, 'portability-export.json');
		const again = await importFile(alice, 'portability-export.json');
		expect(again.map(result => [result.status, result.duplicate])).toEqual([[200, true], [200, true]]);
		expect((await hub(alice)).receipts).toHaveLength(2);
	});

	it('keeps the same export imported by two people as two separate histories', async () => {
		await importFile(alice, 'portability-export.json');
		const forBob = await importFile(bob, 'portability-export.json');
		expect(forBob.map(result => result.status)).toEqual([201, 201]);
		const [aliceIds, bobIds] = [(await hub(alice)).receipts.map(receipt => receipt.id), (await hub(bob)).receipts.map(receipt => receipt.id)];
		expect(bobIds).toHaveLength(2);
		expect(bobIds.some(id => aliceIds.includes(id))).toBe(false);
	});

	it('refuses an import without a session', async () => {
		const table = readPortableFile(fixture('portability-export.json'));
		const [receipt] = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'EUR' }).receipts;
		expect((await receiptsRoute.POST(event('nope', 'POST', await portablePayload(receipt)))).status).toBe(401);
	});
});
