import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { SecretBox, setSecretBox } from '#lib/server/secretBox';
import * as testRoute from '../../../routes/api/admin/receipt-engine/test/+server';
import * as modelsRoute from '../../../routes/api/admin/receipt-engine/openai-models/+server';
import { chatExtract, createOpenAiEngine, listModels, OPENAI_PRESET_DEFAULTS } from './openaiCompatible';
import { engineFactory } from './orchestrator';
import { validateExtraction } from './schema';
import { auditLog, keyAad, monthlyUsage, readEngineSettings, saveEngineSettings, type EngineSettingsRow } from './settings';
import { TEST_RECEIPT, scoreTestReading, testReceiptImage } from './testReceipt';
import { EngineFailure } from './types';

const KEY = 'sk-test-0123456789abcdef';
const READING = {
	storeName: 'GROLY TEST MARKET', purchasedAt: '2026-12-01T10:30', currency: 'EUR', total: 10.98, itemCount: null, subtotalHT: null,
	items: [
		{ name: 'APPLES 1KG', code: null, quantity: 1, unit: null, unitPrice: null, amount: 2.4, discount: 0, vat: null, confidence: 0.98 },
		{ name: 'BREAD', code: null, quantity: 1, unit: null, unitPrice: null, amount: 1.85, discount: 0, vat: null, confidence: 0.98 },
		{ name: 'MILK', code: null, quantity: 2, unit: null, unitPrice: 0.99, amount: 1.98, discount: 0, vat: null, confidence: 0.97 },
		{ name: 'COFFEE', code: null, quantity: 1, unit: null, unitPrice: null, amount: 4.75, discount: 0, vat: null, confidence: 0.99 }
	]
};

type Seen = { url?: string; auth?: string; body: any };
const seen: Seen[] = [];
let mode: 'ok' | 'no_schema' | 'fenced' | 'parts' | 401 | 429 | 500 | 503 | 'garbage' = 'ok';
let server: Server;
let base = '';

const read = (req: IncomingMessage) => new Promise<string>(resolve => { const chunks: Buffer[] = []; req.on('data', c => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks).toString())); });
const json = (res: import('node:http').ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

beforeAll(async () => {
	server = createServer(async (req, res) => {
		const text = await read(req);
		const body = text ? JSON.parse(text) : null;
		seen.push({ url: req.url, auth: req.headers.authorization, body });
		if (req.url === '/v1/models') { json(res, 200, { object: 'list', data: [{ id: 'models/gemini-flash' }, { id: 'llava:13b' }, { id: 'llava:13b' }, { nope: 1 }] }); return; }
		if (req.url !== '/v1/chat/completions') { json(res, 404, {}); return; }
		if (typeof mode === 'number') { json(res, mode, { error: { message: `bad key ${KEY}` } }); return; }
		if (mode === 'no_schema' && body.response_format) { json(res, 400, { error: { message: 'response_format not supported' } }); return; }
		const content = mode === 'garbage' ? 'I cannot read this.' : mode === 'fenced' ? `Sure!\n\`\`\`json\n${JSON.stringify(READING)}\n\`\`\`` : JSON.stringify(READING);
		json(res, 200, { choices: [{ message: { role: 'assistant', content: mode === 'parts' ? [{ type: 'text', text: content }] : content } }] });
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { seen.length = 0; mode = 'ok'; });

const target = () => ({ baseUrl: base, model: 'llava:13b', key: KEY, policy: { allowLoopback: true } });
const hints = { country: 'FR', language: 'fr' as const, currency: 'EUR' };
const failure = async (promise: Promise<unknown>) => { try { await promise; return 'ok'; } catch (error) { return error instanceof EngineFailure ? error.code : String(error); } };

describe('OpenAI-compatible adapter', () => {
	it('sends the photo as a data URL with the schema, temperature 0 and the key, and reads the answer', async () => {
		const answer = await chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000));
		expect(validateExtraction(answer)?.items).toHaveLength(4);
		const request = seen[0];
		expect(request.auth).toBe(`Bearer ${KEY}`);
		expect(request.body).toMatchObject({ model: 'llava:13b', temperature: 0, response_format: { type: 'json_schema', json_schema: { name: 'receipt_extraction', strict: true } } });
		expect(request.body.messages[0].content).toContain('ticket de caisse');
		expect(request.body.messages[1].content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,\/9j\//u);
	});

	it('asks once more without response_format when the server refuses it', async () => {
		mode = 'no_schema';
		const answer = await chatExtract(target(), testReceiptImage(), { ...hints, language: null }, AbortSignal.timeout(5000));
		expect(validateExtraction(answer)?.total).toBe(10.98);
		expect(seen).toHaveLength(2);
		expect(seen[1].body.response_format).toBeUndefined();
		expect(seen[1].body.messages[0].content).toContain('"items":[');
	});

	it('reads fenced answers and answers in parts', async () => {
		for (const next of ['fenced', 'parts'] as const) {
			mode = next;
			expect(validateExtraction(await chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000)))?.items).toHaveLength(4);
		}
		mode = 'garbage';
		expect(await failure(chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000)))).toBe('parse_error');
	});

	it('maps refusals, limits and errors to codes without the key', async () => {
		for (const [status, code] of [[401, 'refused'], [429, 'rate_limited'], [500, 'failed']] as const) {
			mode = status;
			try {
				await chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000));
				expect.unreachable();
			} catch (error) {
				expect((error as EngineFailure).code).toBe(code);
				expect(String(error)).not.toContain(KEY);
			}
		}
		expect(await failure(chatExtract({ ...target(), policy: { allowLoopback: false } }, testReceiptImage(), hints, AbortSignal.timeout(5000)))).toBe('network');
		expect(await failure(chatExtract({ ...target(), baseUrl: 'http://169.254.169.254/v1' }, testReceiptImage(), hints, AbortSignal.timeout(5000)))).toBe('network');
	});

	it('calls a 503 of an external service overloaded, and busy only for a model server with one shared queue', async () => {
		mode = 503;
		expect(await failure(chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000)))).toBe('overloaded');
		expect(await failure(chatExtract(target(), testReceiptImage(), hints, AbortSignal.timeout(5000), { sharedQueue: true }))).toBe('busy');
		const row = (openaiPreset: string) => ({ ...readEngineSettings(db), engine: 'openai', openaiPreset, openaiBaseUrl: base, openaiModel: 'm', allowLoopback: true }) as EngineSettingsRow;
		const read = (preset: string) => failure(createOpenAiEngine(row(preset), null).extract(testReceiptImage(), hints, AbortSignal.timeout(5000)) as Promise<unknown>);
		expect(await read('gemini')).toBe('overloaded');
		expect(await read('openrouter')).toBe('overloaded');
		expect(await read('custom')).toBe('overloaded');
		expect(await read('llama_server')).toBe('busy');
		expect(await read('ollama')).toBe('busy');
	});

	it('lists models without the "models/" prefix and without duplicates', async () => {
		expect(await listModels({ baseUrl: base, key: null, policy: { allowLoopback: true } })).toEqual(['gemini-flash', 'llava:13b']);
		expect(seen[0].auth).toBeUndefined();
	});

	it('is available only when configured, with a key where the preset needs one', () => {
		const box = new SecretBox([randomBytes(32)], randomBytes(16));
		const row = (patch: Partial<EngineSettingsRow>) => ({ ...readEngineSettings(db), engine: 'openai', ...patch }) as EngineSettingsRow;
		expect(OPENAI_PRESET_DEFAULTS.gemini.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta/openai');
		expect(createOpenAiEngine(row({ openaiPreset: 'gemini', openaiModel: 'gemini-flash' }), box).available()).toEqual({ ok: false, reason: 'not_configured' });
		expect(createOpenAiEngine(row({ openaiPreset: 'gemini', openaiModel: 'gemini-flash', openaiKey: box.seal(KEY, keyAad('openaiKey')) }), box).available()).toEqual({ ok: true });
		expect(createOpenAiEngine(row({ openaiPreset: 'ollama' }), box).available()).toEqual({ ok: false, reason: 'not_configured' });
		expect(createOpenAiEngine(row({ openaiPreset: 'ollama', openaiModel: 'llava' }), box).available()).toEqual({ ok: true });
		const other = new SecretBox([randomBytes(32)], randomBytes(16));
		expect(createOpenAiEngine(row({ openaiPreset: 'custom', openaiBaseUrl: base, openaiModel: 'x', openaiKey: other.seal(KEY, keyAad('openaiKey')) }), box).available())
			.toEqual({ ok: false, reason: 'key_unreadable' });
		expect(engineFactory('openai')).toBe(createOpenAiEngine);
	});

	it('scores the built-in test receipt', () => {
		expect(scoreTestReading(validateExtraction(READING)!)).toEqual({ items: 4, expectedItems: 4, itemsMatched: 4, total: 10.98, totalMatches: true });
		expect(TEST_RECEIPT.items.reduce((sum, [, amount]) => sum + amount, 0)).toBeCloseTo(TEST_RECEIPT.total, 5);
	});
});

describe('admin test and model list endpoints', () => {
	let admin: { id: string; session: string };
	let member: { session: string };
	const event = (session: string, method: string, body?: unknown, query = '') => {
		const url = new URL(`/api/admin/receipt-engine/test${query}`, 'http://localhost');
		return {
			params: {}, url, route: { id: null }, locals: {},
			request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
			cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} }, getClientAddress: () => '127.0.0.1'
		} as never;
	};

	beforeEach(async () => {
		sqlite.exec('DELETE FROM users; DELETE FROM receipt_engine_settings; DELETE FROM receipt_engine_audit; DELETE FROM receipt_engine_usage');
		const id = await createUser('admin', 'Password123', 'admin');
		admin = { id, session: (await login('admin', 'Password123'))!.sessionId };
		await createUser('member', 'Password123');
		member = { session: (await login('member', 'Password123'))!.sessionId };
		const box = new SecretBox([randomBytes(32)], randomBytes(16));
		setSecretBox(box);
		const saved = saveEngineSettings(db, id, { keys: { openaiKey: KEY }, removeKeys: [], openaiPreset: 'custom', openaiBaseUrl: base, openaiModel: 'llava:13b', allowLoopback: true }, box);
		expect(saved.ok).toBe(true);
	});

	/** Starts a test job and asks for it until it is done, as the panel does. */
	const runTest = async (session: string, engine: string) => {
		const started = await (await testRoute.POST(event(session, 'POST', { engine }))).json() as { job?: string };
		if (!started.job) return started;
		for (let attempt = 0; attempt < 200; attempt++) {
			const view = await (await testRoute.GET(event(session, 'GET', undefined, `?job=${started.job}`))).json();
			if (view.status !== 'running') return view.result;
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		throw new Error('test job did not finish');
	};

	it('reads the synthetic receipt with the saved settings, logs and counts it, never shows the key', async () => {
		const body = await runTest(admin.session, 'openai');
		expect(body).toMatchObject({ ok: true, items: 4, itemsMatched: 4, totalMatches: true, total: 10.98 });
		expect(seen.at(-1)?.auth).toBe(`Bearer ${KEY}`);
		expect(monthlyUsage(db, 'openai')).toMatchObject({ requests: 1, successes: 1 });
		const log = auditLog(db);
		expect(log[0]).toMatchObject({ action: 'engine_tested', detail: { engine: 'openai', ok: true } });
		expect(JSON.stringify(log)).not.toContain(KEY);
		mode = 401;
		const failed = await runTest(admin.session, 'openai');
		expect(failed).toMatchObject({ ok: false, error: 'refused' });
		expect(JSON.stringify(failed)).not.toContain(KEY);
	});

	it('is for administrators only and checks the engine name', async () => {
		expect((await testRoute.POST(event(member.session, 'POST', { engine: 'openai' }))).status).toBe(403);
		expect((await testRoute.GET(event(member.session, 'GET', undefined, '?job=x'))).status).toBe(403);
		expect((await testRoute.GET(event(admin.session, 'GET', undefined, '?job=x'))).status).toBe(404);
		expect((await modelsRoute.GET(event(member.session, 'GET'))).status).toBe(403);
		expect((await testRoute.POST(event(admin.session, 'POST', { engine: 'tesseract' }))).status).toBe(400);
		expect(await (await testRoute.POST(event(admin.session, 'POST', { engine: 'azure' }))).json()).toMatchObject({ ok: false });
	});

	it('lists the models of the saved service', async () => {
		expect(await (await modelsRoute.GET(event(admin.session, 'GET'))).json()).toEqual({ models: ['gemini-flash', 'llava:13b'] });
	});
});
