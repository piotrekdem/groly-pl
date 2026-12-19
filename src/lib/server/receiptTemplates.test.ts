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
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import { findStoreTemplate, recordStoreTemplate, templateKey, validateStoreLayout } from './receiptTemplates';
import { normalizeLines, parseReceiptText } from '#lib/receipts/index';
import { chooseReading, priceColumnOf, receiptLayout } from '#lib/receipts/strategies';

function event(session: string, body: unknown) {
	const url = new URL('/api/shopping-hub/receipts', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

const purchasedAt = Date.UTC(2026, 11, 18, 17, 45);
const LAYOUT = { storeKey: 'ARAVIE', strategy: 'records', columnLeft: 0.7, columnRight: 0.9 };
let alice: { id: string; session: string };
let bob: { id: string; session: string };
const account = async (name: string) => {
	const id = await createUser(name, 'Password123');
	return { id, session: (await login(name, 'Password123'))!.sessionId };
};
const save = (who: { session: string }, body: Record<string, unknown>) =>
	receiptsRoute.POST(event(who.session, { storeName: 'ARAVIE', purchasedAt, source: 'ocr', items: [{ name: 'Boisson', price: 6.76 }], ...body }));
const rows = () => sqlite.prepare('SELECT user_id AS userId, store_key AS storeKey, strategy, column_left AS columnLeft, column_right AS columnRight, uses FROM receipt_store_templates ORDER BY user_id').all();

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
});

describe('store templates', () => {
	it('keys a store by its chain, else its name, in capitals without accents', () => {
		expect(templateKey('E.Leclerc', 'E.LECLERC CONCARNEAU')).toBe('E LECLERC');
		expect(templateKey(null, 'Les Jardins de Kervi')).toBe('LES JARDINS DE KERVI');
		expect(templateKey(null, null)).toBeNull();
		expect(templateKey(null, 'é')).toBeNull();
	});

	it('accepts only a well-formed layout and drops a bad column', () => {
		expect(validateStoreLayout(LAYOUT)).toEqual(LAYOUT);
		expect(validateStoreLayout({ ...LAYOUT, columnLeft: 0.9, columnRight: 0.7 })).toMatchObject({ columnLeft: null, columnRight: null });
		expect(validateStoreLayout({ ...LAYOUT, columnLeft: '0.7' })).toMatchObject({ columnLeft: null });
		expect(validateStoreLayout({ ...LAYOUT, strategy: 'magic' })).toBeNull();
		expect(validateStoreLayout({ ...LAYOUT, storeKey: '' })).toBeNull();
		expect(validateStoreLayout([LAYOUT])).toBeNull();
		expect(validateStoreLayout(null)).toBeNull();
	});

	it('is learnt from a confirmed scanned receipt, per user, and counts uses', async () => {
		expect((await save(alice, { layout: LAYOUT })).status).toBe(201);
		expect((await save(alice, { layout: { ...LAYOUT, columnLeft: 0.72 } })).status).toBe(201);
		expect(rows()).toEqual([{ userId: alice.id, storeKey: 'ARAVIE', strategy: 'records', columnLeft: 0.72, columnRight: 0.9, uses: 2 }]);
		expect(findStoreTemplate(db, alice.id, 'ARAVIE')).toEqual({ strategy: 'records', columnLeft: 0.72, columnRight: 0.9 });
		expect(findStoreTemplate(db, bob.id, 'ARAVIE')).toBeNull();
		// Another strategy replaces it and starts counting again.
		recordStoreTemplate(db, alice.id, { ...LAYOUT, strategy: 'price_column' });
		expect(rows()).toMatchObject([{ strategy: 'price_column', uses: 1 }]);
	});

	it('is not learnt from a manual receipt or a bad layout, and a bad layout never blocks the save', async () => {
		expect((await save(alice, { source: 'manual', layout: LAYOUT })).status).toBe(201);
		expect((await save(alice, { layout: { strategy: 'records' } })).status).toBe(201);
		expect(rows()).toEqual([]);
	});

	it('goes with the account', async () => {
		await save(alice, { layout: LAYOUT });
		await save(bob, { layout: LAYOUT });
		sqlite.prepare('DELETE FROM users WHERE id = ?').run(alice.id);
		expect(rows()).toMatchObject([{ userId: bob.id }]);
	});
});

describe('templates in the parser', () => {
	const word = (text: string, left: number, top: number) => ({ text, confidence: 90, left, top, width: text.length * 12, height: 24 });
	const line = (...words: ReturnType<typeof word>[]) => ({ text: words.map(entry => entry.text).join(' '), confidence: 90, words });

	it('settles a tie for the store\'s usual strategy, never against a reading that closes', () => {
		const lines = normalizeLines('SKLEP\nMASLO 7,99\nCHLEB 4,50\nSUMA PLN 12,49');
		expect(chooseReading(lines, 0, null).strategy).toBe('lines');
		expect(parseReceiptText(lines, { template: { strategy: 'records', columnLeft: null, columnRight: null } }).strategy).toBe('lines');
	});

	it('gives the price column of the template when the photo shows too few amounts', () => {
		const lines = [line(word('MASLO', 40, 0), word('7,99', 600, 0)), line(word('CHLEB', 40, 40), word('4.5O', 600, 40)), line(word('SUMA', 40, 80), word('12', 600, 80))];
		expect(priceColumnOf(lines)).toBeNull();
		expect(priceColumnOf(lines, { strategy: 'price_column', columnLeft: 0.9, columnRight: 1 })).toMatchObject({ left: 583.2, right: 648 });
		expect(receiptLayout(lines, 'lines')).toEqual({ strategy: 'lines', columnLeft: null, columnRight: null });
	});
});
