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

// The OCR engine is replaced: tests feed the text Tesseract would return.
const ocr = vi.hoisted(() => ({ calls: [] as Array<{ bytes: number; languages: string[] }>, results: [] as Array<string[] | Error> }));
vi.mock('#lib/server/ocrEngine', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/server/ocrEngine')>();
	return {
		...original,
		recognizeImage: async (image: Uint8Array, options: { languages: string[] }) => {
			ocr.calls.push({ bytes: image.byteLength, languages: options.languages });
			const next = ocr.results.shift();
			if (!next) throw new Error('no OCR result queued');
			if (next instanceof Error) throw next;
			return { lines: next.map(text => ({ text, confidence: 90, words: [] })), languages: options.languages, durationMs: 5 };
		}
	};
});

import { db, sqlite } from '#lib/db';
import { users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import { OcrError, OCR_LIMITS } from '#lib/server/ocrEngine';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';
import * as scanRoute from '../../routes/api/shopping-hub/receipts/scan/+server';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

function jsonEvent(session: string, path: string, method: string, body: unknown) {
	const url = new URL(path, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

function scanEvent(session: string, fields: { image?: Blob | string; country?: string } = {}) {
	const url = new URL('/api/shopping-hub/receipts/scan', 'http://localhost');
	const form = new FormData();
	if (typeof fields.image === 'string') form.set('image', fields.image);
	else if (fields.image !== undefined) form.set('image', fields.image, 'receipt.jpg');
	if (fields.country !== undefined) form.set('country', fields.country);
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method: 'POST', body: form }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

const scan = async (session: string, fields: Parameters<typeof scanEvent>[1]) => {
	const response = await scanRoute.POST(scanEvent(session, fields));
	return { status: response.status, headers: response.headers, body: await response.json() };
};
const image = (bytes = JPEG, type = 'image/jpeg') => new Blob([bytes], { type });

type Account = { id: string; session: string };
async function account(username: string, lang = 'pl'): Promise<Account> {
	const id = await createUser(username, 'Password123');
	db.update(users).set({ settings: JSON.stringify({ lang }) }).where(eq(users.id, id)).run();
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}
const createProduct = async (who: Account, body: Record<string, unknown>) =>
	(await hubRoute.POST(jsonEvent(who.session, '/api/shopping-hub', 'POST', body))).json();

const POLISH = ['Biedronka', '2026-12-18 19:22', 'PARAGON FISKALNY', 'MLEKO 3,2% 1L 2 x3,49 6,98C', 'LAIT 2,50C', 'MASLO EXTRA 200G 7,99A',
	'CHLEB 5900000000015 4,99C', 'PIEROGI RUSKIE 12,99C', 'SUMA PLN 35,45'];

let alice: Account;
let bob: Account;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	ocr.calls.length = 0;
	ocr.results.length = 0;
	alice = await account('alice', 'pl');
	bob = await account('bob', 'fr');
});

describe('POST /api/shopping-hub/receipts/scan', () => {
	it('returns a draft with matches by EAN, base name, alternative name and the matcher', async () => {
		await createProduct(alice, { name: 'Mleko 3,2% 1L' });
		const butter = await createProduct(alice, { name: 'Masło extra 200g' });
		const milk = await createProduct(alice, { name: 'Mleko' });
		const bread = await createProduct(alice, { name: 'Chleb żytni', barcode: '5900000000015' });
		await namesRoute.PUT(jsonEvent(alice.session, '/api/shopping-hub/names', 'PUT', { productId: milk.id, locale: 'fr', name: 'Lait' }));
		ocr.results.push(POLISH);

		const { status, body } = await scan(alice.session, { image: image() });
		expect(status).toBe(200);
		expect(ocr.calls).toEqual([{ bytes: JPEG.byteLength, languages: ['pol', 'eng'] }]);
		expect(body.draft).toMatchObject({ country: 'PL', currency: 'PLN', storeName: 'Biedronka', purchasedAt: '2026-12-18T19:22', total: 35.45, itemsTotal: 35.45, warnings: [] });
		expect(body.draft.items.map((item: { name: string; barcode: string | null; match: { via: string; productName: string } | null }) =>
			[item.name, item.barcode, item.match?.via ?? null, item.match?.productName ?? null])).toEqual([
			['MLEKO 3,2% 1L', null, 'name', 'Mleko 3,2% 1L'],
			['LAIT', null, 'alias', 'Mleko'],
			['MASLO EXTRA 200G', null, 'name', 'Masło extra 200g'],
			['CHLEB', '5900000000015', 'barcode', 'Chleb żytni'],
			['PIEROGI RUSKIE', null, null, null]
		]);
		expect(body.draft.items[2].match.productId).toBe(butter.id);
		expect(body.draft.items[3].match.productId).toBe(bread.id);
		expect(body.draft.items[0]).toMatchObject({ quantity: 2, unitPrice: 3.49, price: 6.98, vatCode: 'C', confidence: 90 });
		expect(body.lines[0]).toEqual({ text: 'Biedronka', confidence: 90 });
		expect(body.ocr).toEqual({ languages: ['pol', 'eng'], durationMs: 5 });
	});

	it('stores nothing: no receipt, no product, no price', async () => {
		ocr.results.push(POLISH);
		await scan(alice.session, { image: image() });
		const counts = ['shopping_receipts', 'shopping_products', 'shopping_price_observations', 'shopping_receipt_item_snapshots']
			.map(table => (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
		expect(counts).toEqual([0, 0, 0, 0]);
	});

	it('matches only the requester\'s own catalog', async () => {
		await createProduct(bob, { name: 'Mleko 3,2% 1L', barcode: '5900000000015' });
		ocr.results.push(POLISH);
		const { body } = await scan(alice.session, { image: image() });
		expect(body.draft.items.every((item: { match: unknown }) => item.match === null)).toBe(true);
	});

	it('uses the forced country and its language data', async () => {
		ocr.results.push(['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €']);
		const { body } = await scan(alice.session, { image: image(PNG, 'image/png'), country: 'FR' });
		expect(ocr.calls[0].languages).toEqual(['fra', 'eng']);
		expect(body.draft).toMatchObject({ country: 'FR', currency: 'EUR', total: 1.15 });
	});

	it('reads the photo again with French data when a Polish user scans a French receipt', async () => {
		ocr.results.push(['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €', 'TVA 5,5%'], ['CARREFOUR', 'LAIT DEMI-ÉCRÉMÉ 1,15 €', 'TOTAL A PAYER 1,15 €']);
		const { body } = await scan(alice.session, { image: image() });
		expect(ocr.calls.map(call => call.languages)).toEqual([['pol', 'eng'], ['fra', 'eng']]);
		expect(body.draft.items[0].name).toBe('LAIT DEMI-ÉCRÉMÉ');
		expect(body.ocr.durationMs).toBe(10);
	});

	it('validates the upload', async () => {
		expect((await scan(alice.session, {})).body.error).toBe('invalid_request');
		expect((await scan(alice.session, { image: 'text' })).body.error).toBe('invalid_request');
		expect((await scan(alice.session, { image: image(), country: 'germany' })).body.error).toBe('invalid_request');
		const gif = await scan(alice.session, { image: image(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'image/jpeg') });
		expect(gif).toMatchObject({ status: 415, body: { error: 'unsupported_image' } });
		expect((await scan(alice.session, { image: image(new Uint8Array()) })).body.error).toBe('unsupported_image');
		const big = await scan(alice.session, { image: image(new Uint8Array(OCR_LIMITS.maxImageBytes + 1)) });
		expect(big).toMatchObject({ status: 413, body: { error: 'image_too_large' } });
		expect(ocr.calls).toHaveLength(0);
	});

	it('refuses a request without multipart data', async () => {
		const response = await scanRoute.POST(jsonEvent(alice.session, '/api/shopping-hub/receipts/scan', 'POST', { image: 'x' }));
		expect(response.status).toBe(400);
		expect((await response.json()).error).toBe('invalid_request');
	});

	it('maps OCR engine errors to stable codes', async () => {
		const cases: Array<[OcrError['code'], number]> = [['ocr_unavailable', 503], ['ocr_busy', 429], ['ocr_timeout', 504], ['ocr_failed', 422]];
		for (const [code, status] of cases) {
			ocr.results.push(new OcrError(code));
			const result = await scan(alice.session, { image: image() });
			expect(result, code).toMatchObject({ status, body: { error: code } });
			if (code === 'ocr_busy') expect(result.headers.get('Retry-After')).toBe('5');
		}
	});

	it('requires a signed-in user', async () => {
		const response = await scanRoute.POST(scanEvent('no-session', { image: image() }));
		expect(response.status).toBe(401);
		expect(ocr.calls).toHaveLength(0);
	});
});
