import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Stage 4 end to end: a creased, slanted photo goes through the real OCR engine code
// (Tesseract itself is a fake process printing TSV), the word boxes are regrouped
// into lines, the receipt is parsed and matched, and several files are imported in
// one queue through the real scan and receipts APIs, separately for each account.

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

const tesseract = { runs: 0, tsv: '' };
vi.mock('node:child_process', () => ({
	spawn: (_command: string, args: string[]) => {
		const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: () => boolean };
		child.stdin = new PassThrough();
		child.stdout = new PassThrough();
		child.stderr = new PassThrough();
		child.kill = () => true;
		child.stdin.resume();
		setImmediate(() => {
			if (args.includes('tsv')) tesseract.runs++;
			child.stdout.end(args.includes('tsv') ? tesseract.tsv : '');
			child.stderr.end('');
			child.emit('close', 0);
		});
		return child;
	}
}));

import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { resetOcrEngineForTests } from '#lib/server/ocrEngine';
import { runBatch } from '#lib/receipts/batchImport';
import { editableFromScan, type ScanResponse, type StoredReceipt } from '#lib/receipts/scanDraft';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as scanRoute from '../../routes/api/shopping-hub/receipts/scan/+server';

// ---------------------------------------------------------------- a creased photo as TSV

const SLOPE = 0.06;
const HEIGHT = 26;
const SPACING = 44;
/** Names in block 1, prices in block 2 (as Tesseract reads a receipt with a wide gap). */
const ROWS: Array<[string, string]> = [
	['INTERMARCHE', ''],
	['Ticket 0412 Caisse 002 le 06/12/2026 18h07', ''],
	['LAIT DEMI ECREME UHT', ''],
	['2 X 0,99', '1,98'],
	['CHIPS NATURE 2466', '1,79'],
	['MAYONNAISE 330q', '2,15'],
	['PAIN DE MIE COMPLET', '1,49'],
	['TOTAL', '7,41'],
	['CB', '7,41']
];

function creasedTsv(): string {
	const out = ['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'];
	const word = (block: number, line: number, number: number, text: string, left: number, row: number) => {
		const width = text.length * 15;
		const top = Math.round(80 + row * SPACING + SLOPE * (left + width / 2) - HEIGHT / 2);
		out.push(`5\t1\t${block}\t1\t${line}\t${number}\t${left}\t${top}\t${width}\t${HEIGHT}\t91\t${text}`);
	};
	ROWS.forEach(([name, price], row) => {
		let left = 30;
		name.split(' ').forEach((text, index) => { word(1, row + 1, index + 1, text, left, row); left += text.length * 15 + 15; });
		if (price) word(2, row + 1, 1, price, 640, row);
	});
	return out.join('\n');
}

// ---------------------------------------------------------------- helpers

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../receipts/fixtures/${name}`, import.meta.url)));

function event(session: string, path: string, init: { method: string; json?: unknown; form?: FormData }) {
	const url = new URL(path, 'http://localhost');
	const request = init.form
		? new Request(url, { method: init.method, body: init.form })
		: new Request(url, init.json === undefined ? { method: init.method } : { method: init.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.json) });
	return {
		params: {}, url, route: { id: null }, locals: {}, request,
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

type Account = { id: string; session: string };
async function account(name: string): Promise<Account> {
	const id = await createUser(name, 'Password123');
	return { id, session: (await login(name, 'Password123'))!.sessionId };
}

async function scan(who: Account, bytes: Uint8Array, name: string) {
	const form = new FormData();
	form.set('image', new Blob([bytes.slice()]), name);
	const response = await scanRoute.POST(event(who.session, '/api/shopping-hub/receipts/scan', { method: 'POST', form }));
	return { status: response.status, body: await response.json() };
}

type Hub = { receipts: Array<StoredReceipt & { source: string; itemCount: number }>; products: Array<{ id: string; name: string }> };
const hub = async (who: Account): Promise<Hub> => (await hubRoute.GET(event(who.session, '/api/shopping-hub', { method: 'GET' }))).json();

/** The multi-file queue of the app, with the real scan and receipts APIs behind it. */
async function importFiles(who: Account, files: Array<{ name: string; bytes: Uint8Array }>) {
	const stored = (await hub(who)).receipts;
	return runBatch(files, {
		fileName: file => file.name,
		stored,
		scan: async file => {
			const { status, body } = await scan(who, file.bytes, file.name);
			return status === 200 ? { ok: true, receipt: editableFromScan(body as ScanResponse, [], 'EUR') } : { ok: false, error: body.error };
		},
		save: async payload => {
			const response = await receiptsRoute.POST(event(who.session, '/api/shopping-hub/receipts', { method: 'POST', json: payload }));
			const body = await response.json();
			return response.ok ? { ok: true, receiptId: body.receiptId, itemCount: body.itemCount, duplicate: Boolean(body.duplicate) } : { ok: false, error: body.error };
		}
	});
}

let alice: Account;
let bob: Account;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	resetOcrEngineForTests();
	tesseract.runs = 0;
	tesseract.tsv = creasedTsv();
	alice = await account('alice');
	bob = await account('bob');
});

describe('a creased, slanted receipt photo', () => {
	it('keeps every price on its own item and reads the header, the multiplier and the weights', async () => {
		const { status, body } = await scan(alice, JPEG, 'photo.jpg');
		expect(status).toBe(200);
		expect(tesseract.runs).toBe(1);
		expect(body.input).toBe('image');
		expect(body.draft).toMatchObject({ receiptNumber: '0412', purchasedAt: '2026-12-06T18:07', total: 7.41, itemsTotal: 7.41, warnings: [] });
		expect(body.draft.items.map((item: { name: string; quantity: number; unitPrice: number; price: number }) => [item.name, item.quantity, item.unitPrice, item.price])).toEqual([
			['LAIT DEMI ECREME UHT', 2, 0.99, 1.98],
			['CHIPS NATURE 246G', 1, 1.79, 1.79],
			['MAYONNAISE 330G', 1, 2.15, 2.15],
			['PAIN DE MIE COMPLET', 1, 1.49, 1.49]
		]);
	});

	it('matches the items only against the catalog of the person who scans', async () => {
		const create = (who: Account, name: string) => hubRoute.POST(event(who.session, '/api/shopping-hub', { method: 'POST', json: { name } }));
		await create(alice, 'Mayonnaise 330G');
		await create(bob, 'Pain de mie complet');
		const forAlice = (await scan(alice, JPEG, 'photo.jpg')).body.draft.items as Array<{ name: string; match: { productName: string } | null }>;
		const forBob = (await scan(bob, JPEG, 'photo.jpg')).body.draft.items as Array<{ name: string; match: { productName: string } | null }>;
		expect(forAlice.filter(item => item.match).map(item => item.match!.productName)).toEqual(['Mayonnaise 330G']);
		expect(forBob.filter(item => item.match).map(item => item.match!.productName)).toEqual(['Pain de mie complet']);
	});
});

describe('importing several files in one go', () => {
	const files = () => [
		{ name: 'photo.jpg', bytes: JPEG },
		{ name: 'e-mail.eml', bytes: fixture('intermarche-e-mail.eml') },
		{ name: 'same-photo.jpg', bytes: JPEG },
		{ name: 'page.html', bytes: fixture('intermarche-e-mail.html') },
		{ name: 'notes.txt', bytes: new TextEncoder().encode('not a receipt') }
	];

	it('saves new receipts, reports duplicates and errors, and reads photos one at a time', async () => {
		const entries = await importFiles(alice, files());
		expect(entries.map(entry => [entry.name, entry.status])).toEqual([
			['photo.jpg', 'imported'], ['e-mail.eml', 'imported'], ['same-photo.jpg', 'duplicate'], ['page.html', 'duplicate'], ['notes.txt', 'failed']
		]);
		expect(entries[4].error).toBe('unsupported_image');
		expect(tesseract.runs).toBe(2);
		const saved = (await hub(alice)).receipts;
		expect(saved.map(receipt => [receipt.receiptNumber, receipt.total, receipt.itemCount, receipt.source])).toEqual([['0412', 7.41, 4, 'ocr'], ['0325', 5.83, 4, 'email']]);
	});

	it('finds nothing to repeat the second time and keeps each account apart', async () => {
		await importFiles(alice, files());
		const again = await importFiles(alice, files());
		expect(again.map(entry => entry.status)).toEqual(['duplicate', 'duplicate', 'duplicate', 'duplicate', 'failed']);
		expect((await hub(alice)).receipts).toHaveLength(2);

		const forBob = await importFiles(bob, files());
		expect(forBob.map(entry => entry.status)).toEqual(['imported', 'imported', 'duplicate', 'duplicate', 'failed']);
		const [aliceIds, bobIds] = [(await hub(alice)).receipts.map(receipt => receipt.id), (await hub(bob)).receipts.map(receipt => receipt.id)];
		expect(bobIds).toHaveLength(2);
		expect(bobIds.some(id => aliceIds.includes(id))).toBe(false);
	});

	it('refuses the queue without a session', async () => {
		const { status } = await scan({ id: 'x', session: 'nope' }, JPEG, 'photo.jpg');
		expect(status).toBe(401);
		expect(tesseract.runs).toBe(0);
	});
});
