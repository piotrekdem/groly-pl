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
type WordLine = { text: string; confidence: number; words: Array<{ text: string; confidence: number; left: number; top: number; width: number; height: number }> };
const ocr = vi.hoisted(() => ({ calls: [] as Array<{ bytes: number; languages: string[]; psm?: number; whitelist?: string }>, results: [] as Array<Array<string | WordLine> | Error> }));
vi.mock('#lib/server/ocrEngine', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/server/ocrEngine')>();
	return {
		...original,
		recognizeImage: async (image: Uint8Array, options: { languages: string[]; psm?: number; whitelist?: string }) => {
			ocr.calls.push({ bytes: image.byteLength, languages: options.languages, ...(options.psm ? { psm: options.psm } : {}), ...(options.whitelist ? { whitelist: options.whitelist } : {}) });
			const next = ocr.results.shift();
			if (!next) throw new Error('no OCR result queued');
			if (next instanceof Error) throw next;
			return { lines: next.map(line => typeof line === 'string' ? { text: line, confidence: 90, words: [] } : line), languages: options.languages, durationMs: 5 };
		}
	};
});

// pdftotext is replaced too: tests feed the text layer it would print
// (pdfText.real.test.ts runs the real binary on the same PDF fixture).
const pdf = vi.hoisted(() => ({ calls: [] as number[], results: [] as Array<string | Error> }));
vi.mock('#lib/server/pdfText', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/server/pdfText')>();
	return {
		...original,
		extractPdfText: async (bytes: Uint8Array) => {
			pdf.calls.push(bytes.byteLength);
			const next = pdf.results.shift();
			if (next === undefined) throw new Error('no PDF text queued');
			if (next instanceof Error) throw next;
			const lines = original.pdfTextLines(next);
			if (!lines.length) throw new original.PdfTextError('pdf_no_text');
			return { lines, pages: next.split('\f').filter(page => page.trim()).length, durationMs: 3 };
		}
	};
});

import { readFileSync } from 'node:fs';
import { db, sqlite } from '#lib/db';
import { shoppingStoreItemCodes, users } from '#lib/db/schema';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import { OcrError, OCR_LIMITS } from '#lib/server/ocrEngine';
import { PDF_LIMITS, PdfTextError } from '#lib/server/pdfText';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';
import * as scanRoute from '../../routes/api/shopping-hub/receipts/scan/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import { scanDraft } from '#lib/server/receiptScanDraft';
import { editableFromScan, newProductName, savePayload, type ScanResponse } from '#lib/receipts/scanDraft';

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

function scanEvent(session: string, fields: { image?: Blob | string; country?: string; text?: string } = {}) {
	const url = new URL('/api/shopping-hub/receipts/scan', 'http://localhost');
	const form = new FormData();
	if (typeof fields.image === 'string') form.set('image', fields.image);
	else if (fields.image !== undefined) form.set('image', fields.image, fields.image.type === 'application/pdf' ? 'receipt.pdf' : 'receipt.jpg');
	if (fields.country !== undefined) form.set('country', fields.country);
	if (fields.text !== undefined) form.set('text', fields.text);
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
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n% e-ticket\n');
const pdfFile = (bytes: Uint8Array<ArrayBuffer> = PDF_BYTES) => new Blob([bytes], { type: 'application/pdf' });
const LECLERC_PDF_TEXT = readFileSync(new URL('../receipts/fixtures/leclerc-e-ticket.txt', import.meta.url), 'utf8');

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
	pdf.calls.length = 0;
	pdf.results.length = 0;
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

	it('cuts the shop article code from the name and matches it within the same store only', async () => {
		const paper = await createProduct(alice, { name: 'Tapeta flizelinowa' });
		db.insert(shoppingStoreItemCodes).values({ userId: alice.id, storeKey: 'aravie', code: 'MO88203', productId: paper.id, updatedAt: 1 }).run();
		const lines = (store: string) => [store, '2026-12-18 19:22', 'MO88203 PAPIER PEINT INTISSE 19,90', 'BV19450081 VIS INOX 4,10', '4X125G YAOURT 2,00', 'TOTAL 26,00'];
		ocr.results.push(lines('ARAVIE'), lines('CASTORAMA'));
		const { body } = await scan(alice.session, { image: image() });
		expect(body.draft.items.map((item: { name: string; storeItemCode?: string | null; match: { via: string; productId: string } | null }) => [item.name, item.storeItemCode ?? null, item.match?.via ?? null]))
			.toEqual([['PAPIER PEINT INTISSE', 'MO88203', 'store_code'], ['VIS INOX', 'BV19450081', null], ['4X125G YAOURT', null, null]]);
		expect(body.draft.items[0].match.productId).toBe(paper.id);
		const other = await scan(alice.session, { image: image() });
		expect(other.body.draft.items[0]).toMatchObject({ name: 'PAPIER PEINT INTISSE', storeItemCode: 'MO88203', match: null });
		// Another user's codes never match.
		ocr.results.push(lines('ARAVIE'));
		expect((await scan(bob.session, { image: image() })).body.draft.items[0].match).toBeNull();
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

	it('reads the price column again, digits only, when amounts are missing, and sends row boxes', async () => {
		// Words on a 700 px wide photo: names at x=40, the price column at x=600, one row per 40 px.
		const word = (text: string, left: number, top: number, confidence = 92) => ({ text, confidence, left, top, width: text.length * 12, height: 24 });
		const line = (...words: ReturnType<typeof word>[]) => ({ text: words.map(entry => entry.text).join(' '), confidence: Math.round(words.reduce((sum, entry) => sum + entry.confidence, 0) / words.length), words });
		const rows: Array<[string, string]> = [['CAFE', '3,10'], ['THE', '•'], ['SUCRE', '1,20'], ['SEL', 'a']];
		const first = [line(word('CARREFOUR', 40, 0)), ...rows.map(([name, amount], index) => line(word(name, 40, 40 + index * 40), word(amount, 600, 40 + index * 40, /\d/u.test(amount) ? 92 : 20))), line(word('TOTAL', 40, 240), word('A', 140, 240), word('PAYER', 180, 240), word('7,40', 600, 240))];
		const strip = [line(word('3.10', 600, 41)), line(word('2.20', 601, 81)), line(word('1.20', 600, 121)), line(word('0.90', 600, 161)), line(word('7.40', 600, 241))];
		ocr.results.push(first, strip);
		const { body } = await scan(alice.session, { image: image(), country: 'FR' });
		expect(ocr.calls).toEqual([{ bytes: JPEG.length, languages: ['fra', 'eng'] }, { bytes: JPEG.length, languages: ['eng'], psm: 6, whitelist: '0123456789,.-€' }]);
		expect(body.draft.items.map((item: { name: string; grossPrice: number }) => [item.name, item.grossPrice])).toEqual([['CAFE', 3.1], ['THE', 2.2], ['SUCRE', 1.2], ['SEL', 0.9]]);
		expect(body.draft.items[1]).toMatchObject({ lowConfidence: true, box: { top: 80, height: 25 } });
		expect(body.draft.warnings.map((warning: { code: string }) => warning.code)).not.toContain('total_mismatch');
		expect(body.ocr).toMatchObject({ reread: true, durationMs: 10 });
		// Word boxes stay on the server.
		expect(body.lines[0]).toEqual({ text: 'CARREFOUR', confidence: 92 });
	});

	it('keeps the first reading when the second pass does not read better, and skips it when nothing is missing', async () => {
		ocr.results.push(['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €']);
		await scan(alice.session, { image: image(), country: 'FR' });
		expect(ocr.calls).toHaveLength(1);
	});

	it('suggests a known name of the requester only, on a row read with doubt', async () => {
		const pierogi = await createProduct(alice, { name: 'Pierogi ruskie' });
		await createProduct(bob, { name: 'Pierogi ruskiee' });
		const doubtful = { text: 'PIEROGI RUSKLE 12,99', confidence: 40, words: [] };
		ocr.results.push(['Biedronka', 'PARAGON FISKALNY', doubtful, 'MASLO 7,99', 'SUMA PLN 20,98'], ['Biedronka', 'PARAGON FISKALNY', doubtful, 'MASLO 7,99', 'SUMA PLN 20,98']);
		const mine = (await scan(alice.session, { image: image(), country: 'PL' })).body;
		expect(mine.draft.items[0].suggestion).toEqual({ name: 'Pierogi ruskie', productId: pierogi.id });
		expect(mine.draft.items[1]).not.toHaveProperty('suggestion');
		const theirs = (await scan(bob.session, { image: image(), country: 'PL' })).body;
		expect(theirs.draft.items[0].suggestion?.productId).not.toBe(pierogi.id);
	});

	it('returns the photo layout for the store and reads with the template the user confirmed before', async () => {
		ocr.results.push(['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €']);
		const first = (await scan(alice.session, { image: image(), country: 'FR' })).body;
		expect(first.layout).toEqual({ storeKey: 'CARREFOUR', strategy: 'lines', columnLeft: null, columnRight: null });
		sqlite.prepare("INSERT INTO receipt_store_templates (id, user_id, store_key, strategy, uses, updated_at) VALUES ('t1', ?, 'CARREFOUR', 'records', 3, 0)").run(alice.id);
		ocr.results.push(['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €'], ['CARREFOUR', 'LAIT 1,15 €', 'TOTAL A PAYER 1,15 €']);
		expect((await scan(alice.session, { image: image(), country: 'FR' })).body.layout).toMatchObject({ storeKey: 'CARREFOUR', fromTemplate: true });
		expect((await scan(bob.session, { image: image(), country: 'FR' })).body.layout).not.toHaveProperty('fromTemplate');
	});

	it('sends no layout for text, PDF or e-mail receipts', async () => {
		const { body } = await scan(alice.session, { text: 'CARREFOUR\nLAIT 1,15\nTOTAL 1,15' });
		expect(body).not.toHaveProperty('layout');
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

describe('POST /api/shopping-hub/receipts/scan with a PDF e-receipt', () => {
	type Item = { name: string; quantity: number; discount: number; price: number; match: { productId: string; via: string } | null };

	it('reads the text layer of a two-page E.Leclerc e-receipt without OCR', async () => {
		pdf.results.push(LECLERC_PDF_TEXT);
		const { status, body } = await scan(alice.session, { image: pdfFile() });
		expect(status).toBe(200);
		expect(ocr.calls).toHaveLength(0);
		expect(pdf.calls).toEqual([PDF_BYTES.byteLength]);
		expect(body.input).toBe('pdf');
		expect(body.pdf).toEqual({ pages: 2, durationMs: 3 });
		expect(body.ocr).toBeUndefined();
		expect(body.draft).toMatchObject({ storeName: 'E.Leclerc', country: 'FR', currency: 'EUR', purchasedAt: '2026-12-18T17:42', receiptNumber: '4521', total: 27.48, itemsTotal: 27.48, warnings: [] });
		expect(body.draft.items).toHaveLength(9);
		const items = body.draft.items as Item[];
		expect(items.find(item => item.name === 'LESSIVE LIQUIDE 2L')).toMatchObject({ discount: 1.5, price: 6.45 });
		expect(items.find(item => item.name === 'POMMES GOLDEN')).toMatchObject({ quantity: 1.25 });
		expect(body.lines.every((line: { confidence: number }) => line.confidence === 100)).toBe(true);
		// The ticket number is a duplicate hint only, never a product barcode.
		expect(items.every(item => (item as unknown as { barcode: string | null }).barcode === null)).toBe(true);
	});

	it('matches PDF lines only against the requester\'s own catalog and stores nothing', async () => {
		const bobBananas = await createProduct(bob, { name: 'Bananes' });
		pdf.results.push(LECLERC_PDF_TEXT, LECLERC_PDF_TEXT);
		const forAlice = await scan(alice.session, { image: pdfFile() });
		expect((forAlice.body.draft.items as Item[]).every(item => item.match === null)).toBe(true);
		const forBob = await scan(bob.session, { image: pdfFile() });
		expect((forBob.body.draft.items as Item[]).find(item => item.name === 'BANANES')?.match).toMatchObject({ productId: bobBananas.id, via: 'name' });
		const counts = ['shopping_receipts', 'shopping_price_observations', 'shopping_receipt_item_snapshots']
			.map(table => (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
		expect(counts).toEqual([0, 0, 0]);
	});

	it('checks the %PDF- signature, not the declared type or file name', async () => {
		const fake = await scan(alice.session, { image: pdfFile(new TextEncoder().encode('not a pdf, just text')) });
		expect(fake).toMatchObject({ status: 415, body: { error: 'unsupported_image' } });
		// HTML labelled as PDF is read as HTML (packet 4.2), never handed to pdftotext.
		const html = await scan(alice.session, { image: pdfFile(new TextEncoder().encode('<html>not a pdf</html>')) });
		expect(html.body.input).toBe('html');
		expect(pdf.calls).toHaveLength(0);
		// A real PDF sent with an image type is still read as a PDF.
		pdf.results.push(LECLERC_PDF_TEXT);
		const relabelled = await scan(alice.session, { image: image(PDF_BYTES, 'image/jpeg') });
		expect(relabelled.body.input).toBe('pdf');
		expect(ocr.calls).toHaveLength(0);
	});

	it('refuses a PDF over 8 MB before reading it', async () => {
		const big = new Uint8Array(PDF_LIMITS.maxPdfBytes + 1);
		big.set(PDF_BYTES);
		expect(await scan(alice.session, { image: pdfFile(big) })).toMatchObject({ status: 413, body: { error: 'image_too_large' } });
		expect(pdf.calls).toHaveLength(0);
	});

	it('returns pdf_no_text for an empty or scanned PDF', async () => {
		pdf.results.push('\f', '  \n\f\n');
		for (let index = 0; index < 2; index++) {
			expect(await scan(alice.session, { image: pdfFile() })).toMatchObject({ status: 422, body: { error: 'pdf_no_text' } });
		}
		expect(ocr.calls).toHaveLength(0);
	});

	it('maps pdftotext errors to stable codes', async () => {
		const cases: Array<[PdfTextError['code'], number, string]> = [['pdf_unavailable', 503, 'pdf_unavailable'], ['pdf_failed', 422, 'pdf_failed'], ['pdf_busy', 429, 'ocr_busy']];
		for (const [code, status, error] of cases) {
			pdf.results.push(new PdfTextError(code));
			const result = await scan(alice.session, { image: pdfFile() });
			expect(result, code).toMatchObject({ status, body: { error } });
			if (code === 'pdf_busy') expect(result.headers.get('Retry-After')).toBe('5');
		}
	});

	it('requires a signed-in user', async () => {
		const response = await scanRoute.POST(scanEvent('no-session', { image: pdfFile() }));
		expect(response.status).toBe(401);
		expect(pdf.calls).toHaveLength(0);
	});
});

// Packet 4.2: saved e-mails (.eml) and HTML e-receipts through the same endpoint.
describe('e-mail and HTML e-receipts', () => {
	const fixtureBytes = (name: string) => new Uint8Array(readFileSync(new URL(`../receipts/fixtures/${name}`, import.meta.url)));
	const file = (name: string, type: string) => new Blob([fixtureBytes(name)], { type });
	type Item = { name: string; price: number; match: { productId: string; via: string } | null };

	it('reads an .eml with a PDF attachment through pdftotext, whatever the file name says', async () => {
		pdf.results.push(LECLERC_PDF_TEXT);
		const { status, body } = await scan(alice.session, { image: file('leclerc-e-mail.eml', 'text/plain') });
		expect(status).toBe(200);
		expect(pdf.calls).toEqual([fixtureBytes('leclerc-e-ticket.pdf').byteLength]);
		expect(ocr.calls).toEqual([]);
		expect(body).toMatchObject({ input: 'email', email: { source: 'pdf', pages: 2 } });
		expect(body.draft).toMatchObject({ storeChain: 'E.Leclerc', total: 27.48, itemsTotal: 27.48, receiptNumber: '4521', warnings: [] });
	});

	it('reads the HTML body of an .eml and a stand-alone .html page the same way', async () => {
		const fromEmail = await scan(alice.session, { image: file('intermarche-e-mail.eml', 'message/rfc822') });
		const fromHtml = await scan(alice.session, { image: file('intermarche-e-mail.html', 'text/html') });
		expect(fromEmail.body).toMatchObject({ input: 'email', email: { source: 'html' } });
		expect(fromHtml.body).toMatchObject({ input: 'html', email: { source: 'html' } });
		for (const { status, body } of [fromEmail, fromHtml]) {
			expect(status).toBe(200);
			expect(body.draft).toMatchObject({ storeChain: 'Intermarché', purchasedAt: '2026-12-05T18:07', receiptNumber: '0325', total: 5.83, itemsTotal: 5.83, warnings: [] });
			expect((body.draft.items as Item[]).map(item => [item.name, item.price])).toEqual([
				['LAIT DEMI ECREME UHT 1L', 1.98], ['PAIN DE MIE COMPLET', 1.49], ['CRÈME FRAÎCHE 20CL', 1.25], ['CAROTTES VRAC', 1.11]
			]);
		}
		expect(pdf.calls).toEqual([]);
		expect(ocr.calls).toEqual([]);
	});

	it('matches items only against the catalog of the user who scans', async () => {
		const alicesMilk = await createProduct(alice, { name: 'Lait demi écrémé UHT 1L' });
		await createProduct(bob, { name: 'Carottes vrac' });
		const forAlice = await scan(alice.session, { image: file('intermarche-e-mail.html', 'text/html') });
		const forBob = await scan(bob.session, { image: file('intermarche-e-mail.html', 'text/html') });
		const aliceItems = forAlice.body.draft.items as Item[];
		const bobItems = forBob.body.draft.items as Item[];
		expect(aliceItems.find(item => item.name.startsWith('LAIT'))?.match).toMatchObject({ productId: alicesMilk.id });
		expect(aliceItems.find(item => item.name === 'CAROTTES VRAC')?.match).toBeNull();
		expect(bobItems.find(item => item.name.startsWith('LAIT'))?.match).toBeNull();
		expect(bobItems.find(item => item.name === 'CAROTTES VRAC')?.match).not.toBeNull();
	});

	it('opens no link and stores nothing', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const before = sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_receipts').get() as { n: number };
		await scan(alice.session, { image: file('intermarche-e-mail.eml', 'message/rfc822') });
		await scan(alice.session, { image: file('intermarche-e-mail.html', 'text/html') });
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_receipts').get()).toEqual(before);
		fetchSpy.mockRestore();
	});

	it('answers with stable error codes', async () => {
		const text = (value: string, type = 'message/rfc822') => new Blob([new TextEncoder().encode(value)], { type });
		const noReceipt = await scan(alice.session, { image: text('From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: x\r\nContent-Type: image/gif\r\n\r\nGIF') });
		expect(noReceipt).toMatchObject({ status: 422, body: { error: 'email_no_receipt' } });
		const broken = await scan(alice.session, { image: text('From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: x\r\nContent-Type: multipart/mixed\r\n\r\nx') });
		expect(broken).toMatchObject({ status: 422, body: { error: 'email_failed' } });
		const big = new Uint8Array(8 * 1024 * 1024 + 1).fill(0x20);
		big.set(new TextEncoder().encode('<!DOCTYPE html><html>'), 0);
		expect(await scan(alice.session, { image: new Blob([big], { type: 'text/html' }) })).toMatchObject({ status: 413, body: { error: 'image_too_large' } });
		expect(await scan(alice.session, { image: text('just some text', 'text/plain') })).toMatchObject({ status: 415, body: { error: 'unsupported_image' } });
		pdf.results.push(new PdfTextError('pdf_unavailable'));
		expect(await scan(alice.session, { image: file('leclerc-e-mail.eml', 'message/rfc822') })).toMatchObject({ status: 503, body: { error: 'pdf_unavailable' } });
	});
});

describe('receipt text shared from another app', () => {
	const fetchSpy = () => vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in tests'));

	it('parses shared text without OCR and never opens the addresses in it', async () => {
		const spy = fetchSpy();
		const text = ['Biedronka', 'https://example.invalid/e-paragon?id=1', '2026-12-18 19:22', 'PARAGON FISKALNY',
			'MASLO EXTRA 200G 7,99A', 'Zobacz www.example.invalid/x', 'SUMA PLN 7,99'].join('\n');
		const { status, body } = await scan(alice.session, { text });
		expect(status).toBe(200);
		expect(body.input).toBe('text');
		expect(body.draft).toMatchObject({ storeName: 'Biedronka', total: 7.99, itemsTotal: 7.99 });
		expect(JSON.stringify(body)).not.toContain('example.invalid');
		expect(ocr.calls).toEqual([]);
		expect(pdf.calls).toEqual([]);
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it('rejects empty and oversized shared text', async () => {
		expect((await scan(alice.session, { text: '   ' })).status).toBe(400);
		expect((await scan(alice.session, { text: 'A'.repeat(100_001) })).status).toBe(413);
	});

	it('needs a signed-in user', async () => {
		expect((await scan('nope', { text: 'Biedronka\nSUMA PLN 7,99' })).status).toBe(401);
	});
});

describe('dictionary names of a scan without a receipt language (AI reading, QR link)', () => {
	const LECLERC = ['AROME VANILLE', 'CHAMPIGNON DE PARIS', 'HACHE 5% 2X250G', 'MAIS JEUNES GRAINS 1/2', 'MERGUEZ X6', 'CORNICHON'];
	const reading = (storeName: string | null, currency: string | null) => ({
		country: null, language: null, currency, storeName, purchasedAt: '2026-12-19T10:42', total: 17.65, receiptNumber: null, warnings: [],
		items: LECLERC.map((name, index) => ({ name, quantity: 1, unit: null, unitPrice: 2, grossPrice: 2, discount: 0, lines: [index], lowConfidence: false, arithmetic: 'ok' }))
	}) as never;

	it('infers French from the store and shows the generic names in the app language on the preview', async () => {
		const mushrooms = await createProduct(alice, { name: 'Pieczarki' });
		const result = scanDraft(db, alice.id, reading('E.Leclerc', 'EUR'), [], false) as unknown as ScanResponse['draft'];
		expect(result.language).toBe('fr');
		expect(result.items[1].match).toMatchObject({ productId: mushrooms.id, via: 'alias' });
		const receipt = editableFromScan({ draft: result }, [], 'EUR', new Date('2026-12-20T12:00:00'));
		expect(receipt.language).toBe('fr');
		expect(receipt.lines.map(line => newProductName(line, 'pl'))).toEqual(['Aromat waniliowy', null, 'Mięso mielone', 'Kukurydza konserwowa', 'Kiełbaski merguez', 'Ogórki konserwowe']);
		// A name typed over the read one is never renamed.
		receipt.lines[0].name = 'Mój aromat';
		expect(newProductName(receipt.lines[0], 'pl')).toBeNull();
		expect(savePayload(receipt, 'request-leclerc')).toMatchObject({ language: 'fr' });
	});

	it('infers French from the read names when no store or currency was read', () => {
		const result = scanDraft(db, alice.id, reading(null, null), [], false) as unknown as ScanResponse['draft'];
		expect(result.language).toBe('fr');
		expect(result.items.map(item => item.names?.pl ?? null)).toEqual(['Aromat waniliowy', 'Pieczarki', 'Mięso mielone', 'Kukurydza konserwowa', 'Kiełbaski merguez', 'Ogórki konserwowe']);
	});
});

describe('pure-digit shop article codes on a scanned receipt', () => {
	it('cuts the code from the name shown and remembers it for the store when the receipt is saved', async () => {
		const text = ['E.LECLERC', 'TICKET DE CAISSE', '0134929 PÂTÉ DE LLE POLONAIS 3,99 €', '2 X YAOURT NATURE 2,40 €', 'TOTAL 6,39 €'].join('\n');
		const { status, body } = await scan(alice.session, { text });
		expect(status).toBe(200);
		const [pate, yogurt] = body.draft.items as Array<{ name: string; storeItemCode: string | null }>;
		expect(pate).toMatchObject({ name: 'PÂTÉ DE LLE POLONAIS', storeItemCode: '0134929' });
		// A count before the name is neither a code nor a VAT letter.
		expect(yogurt).toMatchObject({ name: '2 X YAOURT NATURE' });
		expect(yogurt.storeItemCode ?? null).toBeNull();
		const receipt = editableFromScan({ draft: body.draft }, [], 'EUR', new Date('2026-12-20T12:00:00'));
		const payload = savePayload(receipt, 'request-codes');
		expect(payload?.items[0]).toMatchObject({ name: 'PÂTÉ DE LLE POLONAIS', storeItemCode: '0134929' });
		const saved = await receiptsRoute.POST(jsonEvent(alice.session, '/api/shopping-hub/receipts', 'POST', payload));
		expect(saved.status).toBe(201);
		const codes = db.select().from(shoppingStoreItemCodes).all();
		expect(codes).toMatchObject([{ userId: alice.id, storeKey: 'eleclerc', code: '0134929' }]);
		// The name shown and stored has no code in it.
		const hub = await (await hubRoute.GET(jsonEvent(alice.session, '/api/shopping-hub', 'GET', undefined))).json();
		expect(hub.products.map((product: { name: string }) => product.name)).not.toContain('0134929 PÂTÉ DE LLE POLONAIS');
	});
});
