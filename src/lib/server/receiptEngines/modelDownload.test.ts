import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MODEL_CATALOG, catalogFileBySha } from './modelCatalog';
import { ModelDownloads } from './modelDownload';
import { PARTIAL_DIR, deleteModelFile, listModelFiles } from './modelStore';
import type { CatalogModel } from './modelCatalog';

const MODEL = Buffer.alloc(300_000, 7);
const MMPROJ = Buffer.alloc(120_000, 9);
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const seen: Array<{ url?: string; range?: string }> = [];
let ignoreRange = false;
let server: Server;
let base = '';

beforeAll(async () => {
	server = createServer((req, res) => {
		seen.push({ url: req.url, range: req.headers.range });
		if (req.url === '/redirect/model.gguf') { res.writeHead(302, { Location: '/files/model.gguf' }); res.end(); return; }
		if (req.url === '/loop') { res.writeHead(302, { Location: '/loop' }); res.end(); return; }
		const data = req.url === '/files/model.gguf' ? MODEL : req.url === '/files/mmproj-model.gguf' ? MMPROJ : req.url === '/files/wrong.gguf' ? Buffer.alloc(MMPROJ.length, 1) : null;
		if (!data) { res.writeHead(404); res.end(); return; }
		const from = !ignoreRange && req.headers.range ? Number(/bytes=(\d+)-/u.exec(req.headers.range)?.[1] ?? 0) : 0;
		res.writeHead(from ? 206 : 200, { 'Content-Length': String(data.length - from) });
		res.end(data.subarray(from));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

let directory: string;
const model = (overrides: Partial<CatalogModel['files'][1]> = {}): CatalogModel => ({
	id: 'test-model', name: 'Test', license: 'Apache-2.0', licenseUrl: 'https://example.com', minRamBytes: 1,
	files: [
		{ role: 'model', name: 'model.gguf', url: `${base}/redirect/model.gguf`, size: MODEL.length, sha256: sha(MODEL) },
		{ role: 'mmproj', name: 'mmproj-model.gguf', url: `${base}/files/mmproj-model.gguf`, size: MMPROJ.length, sha256: sha(MMPROJ), ...overrides }
	]
});
// Local test server: plain http on 127.0.0.1 is allowed here only.
const target = async (raw: string) => { const url = new URL(raw); return url.hostname === '127.0.0.1' ? { url, addresses: [{ address: '127.0.0.1', family: 4 }] } : null; };
const make = (catalogModel: CatalogModel = model(), free = 10 ** 12, done: string[] = []) =>
	new ModelDownloads(directory, { target, freeSpace: () => free, catalog: id => id === catalogModel.id ? catalogModel : null, onDone: entry => done.push(entry.id) });

beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'groly-download-')); seen.length = 0; ignoreRange = false; });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('model download', () => {
	it('downloads both files, follows the redirect, verifies them and moves them into place', async () => {
		const done: string[] = [];
		const downloads = make(model(), 10 ** 12, done);
		expect(await downloads.start('test-model')).toEqual({ ok: true });
		await downloads.settled();
		expect(downloads.status()).toMatchObject({ status: 'done', received: MODEL.length + MMPROJ.length, total: MODEL.length + MMPROJ.length });
		expect(readFileSync(path.join(directory, 'model.gguf')).equals(MODEL)).toBe(true);
		expect(existsSync(path.join(directory, PARTIAL_DIR, 'model.gguf'))).toBe(false);
		expect(done).toEqual(['test-model']);
		const files = await listModelFiles(directory);
		expect(files.map(file => [file.name, file.role, file.sha256])).toEqual([['mmproj-model.gguf', 'mmproj', sha(MMPROJ)], ['model.gguf', 'model', sha(MODEL)]]);
		// Already there: nothing is fetched again.
		seen.length = 0;
		await downloads.start('test-model');
		await downloads.settled();
		expect(seen).toEqual([]);
	});

	it('resumes a partial file with Range and starts over when the server ignores it', async () => {
		mkdirSync(path.join(directory, PARTIAL_DIR), { recursive: true });
		writeFileSync(path.join(directory, PARTIAL_DIR, 'model.gguf'), MODEL.subarray(0, 100_000));
		let downloads = make();
		await downloads.start('test-model');
		await downloads.settled();
		expect(seen.find(entry => entry.url === '/files/model.gguf')?.range).toBe('bytes=100000-');
		expect(downloads.status()?.status).toBe('done');
		rmSync(path.join(directory, 'model.gguf'));
		rmSync(path.join(directory, 'mmproj-model.gguf'));
		writeFileSync(path.join(directory, PARTIAL_DIR, 'model.gguf'), MODEL.subarray(0, 50_000));
		ignoreRange = true;
		downloads = make();
		await downloads.start('test-model');
		await downloads.settled();
		expect(downloads.status()?.status).toBe('done');
		expect(readFileSync(path.join(directory, 'model.gguf')).equals(MODEL)).toBe(true);
	});

	it('refuses a file whose checksum or size is wrong, and removes it', async () => {
		let downloads = make(model({ url: `${base}/files/wrong.gguf` }));
		await downloads.start('test-model');
		await downloads.settled();
		expect(downloads.status()).toMatchObject({ status: 'failed', error: 'checksum_mismatch' });
		expect(existsSync(path.join(directory, 'mmproj-model.gguf'))).toBe(false);
		expect(existsSync(path.join(directory, PARTIAL_DIR, 'mmproj-model.gguf'))).toBe(false);
		downloads = make(model({ size: MMPROJ.length - 10 }));
		await downloads.start('test-model');
		await downloads.settled();
		expect(downloads.status()).toMatchObject({ status: 'failed', error: 'size_mismatch' });
	});

	it('checks free space first, refuses unknown models and addresses outside the policy', async () => {
		expect(await make(model(), 1000).start('test-model')).toEqual({ ok: false, error: 'not_enough_space' });
		expect(await make().start('other')).toEqual({ ok: false, error: 'unknown_model' });
		const outside = make(model({ url: 'http://169.254.169.254/latest' }));
		await outside.start('test-model');
		await outside.settled();
		expect(outside.status()).toMatchObject({ status: 'failed', error: 'url_not_allowed' });
		const looping = make(model({ url: `${base}/loop` }));
		await looping.start('test-model');
		await looping.settled();
		expect(looping.status()).toMatchObject({ status: 'failed', error: 'too_many_redirects' });
	});

	it('can be cancelled, and its partial files go', async () => {
		const downloads = make();
		await downloads.start('test-model');
		expect(downloads.cancel()).toBe(true);
		await downloads.settled();
		expect(downloads.status()?.status).toBe('cancelled');
		expect(existsSync(path.join(directory, PARTIAL_DIR, 'model.gguf'))).toBe(false);
	});
});

describe('model files', () => {
	it('marks copies of catalog files as verified and others as own', async () => {
		writeFileSync(path.join(directory, 'own-model.gguf'), 'x');
		writeFileSync(path.join(directory, 'notes.txt'), 'x');
		const files = await listModelFiles(directory, true);
		expect(files).toEqual([{ name: 'own-model.gguf', size: 1, role: 'model', sha256: sha(Buffer.from('x')), catalogId: null }]);
		expect(deleteModelFile(directory, '../own-model.gguf')).toBe(false);
		expect(deleteModelFile(directory, 'own-model.gguf')).toBe(true);
		expect(await listModelFiles(directory)).toEqual([]);
	});

	it('has a catalog with checksums, sizes and permissive licences', () => {
		for (const entry of MODEL_CATALOG) {
			expect(entry.license).toBe('Apache-2.0');
			for (const file of entry.files) {
				expect(file.sha256).toMatch(/^[0-9a-f]{64}$/u);
				expect(file.url).toMatch(/^https:\/\/huggingface\.co\/Qwen\//u);
				expect(catalogFileBySha(file.sha256)?.model.id).toBe(entry.id);
			}
			expect(entry.files.map(file => file.role)).toEqual(['model', 'mmproj']);
		}
	});
});
