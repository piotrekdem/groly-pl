import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

// Tesseract is replaced: the tests feed the lines it would read.
const ocr = vi.hoisted(() => ({ results: [] as string[][] }));
vi.mock('#lib/server/ocrEngine', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/server/ocrEngine')>();
	return {
		...original,
		recognizeImage: async (_image: Uint8Array, options: { languages: string[] }) => {
			const next = ocr.results.shift();
			if (!next) throw new Error('no OCR result queued');
			return { lines: next.map(text => ({ text, confidence: 90, words: [] })), languages: options.languages, durationMs: 5 };
		}
	};
});

import { randomBytes } from 'node:crypto';
import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { parseReceiptText } from '#lib/receipts/index';
import { SecretBox } from '#lib/server/secretBox';
import * as scanRoute from '../../../routes/api/shopping-hub/receipts/scan/+server';
import * as jobRoute from '../../../routes/api/shopping-hub/receipts/scan/jobs/[id]/+server';
import { clearJobs } from './jobs';
import { imageOf, planEngine, readWithEngine, registerEngine } from './orchestrator';
import { auditLog, monthlyUsage, readEngineSettings, saveEngineSettings, type EngineSettingsPatch } from './settings';
import { EngineFailure, type ReceiptEngine } from './types';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const box = new SecretBox([randomBytes(32)], randomBytes(16));
// The OCR missed the amount of THE: the built-in reading does not add up.
const INCOMPLETE = ['CARREFOUR', '19/12/2026 17:15', 'CAFE 3,10', 'THE', 'SUCRE 1,20', 'TOTAL A PAYER 6,50'];
const COMPLETE = ['CARREFOUR', '19/12/2026 17:15', 'CAFE 3,10', 'THE 2,20', 'SUCRE 1,20', 'TOTAL A PAYER 6,50'];
const ANSWER = {
	storeName: 'Carrefour', purchasedAt: '2026-12-19T17:15', currency: 'EUR', total: 6.5, itemCount: null, subtotalHT: null,
	items: [{ name: 'CAFE', amount: 3.1 }, { name: 'THE VERT', amount: 2.2, quantity: 2, unitPrice: 1.1 }, { name: 'SUCRE', amount: 1.2 }]
};

type Fake = ReceiptEngine & { calls: number };
function fakeEngine(answer: () => Promise<unknown>, ready = true): Fake {
	const engine: Fake = {
		id: 'openai', calls: 0,
		available: () => ready ? { ok: true } : { ok: false, reason: 'not_configured' },
		extract: async () => { engine.calls++; return answer(); }
	};
	return engine;
}
const parse = (lines: string[]) => parseReceiptText(lines.map(text => ({ text, confidence: 90 })), { country: 'FR', ocr: true });
const configure = (patch: Partial<EngineSettingsPatch>) => {
	const saved = saveEngineSettings(db, alice.id, { keys: {}, removeKeys: [], ...patch }, box);
	if (!saved.ok) throw new Error(saved.code);
	return saved.row;
};

let alice: { id: string; session: string };
let bob: { id: string; session: string };
let engine: Fake;

beforeEach(async () => {
	sqlite.exec('DELETE FROM users; DELETE FROM receipt_engine_settings; DELETE FROM receipt_engine_usage');
	ocr.results.length = 0;
	const aliceId = await createUser('alice', 'Password123');
	const bobId = await createUser('bob', 'Password123');
	alice = { id: aliceId, session: (await login('alice', 'Password123'))!.sessionId };
	bob = { id: bobId, session: (await login('bob', 'Password123'))!.sessionId };
	engine = fakeEngine(async () => ANSWER);
	registerEngine('openai', () => engine);
});
afterEach(() => {
	registerEngine('openai', null);
	clearJobs();
});

describe('planEngine', () => {
	it('runs the chosen engine only when it is needed, allowed and configured', () => {
		const incomplete = parse(INCOMPLETE);
		const complete = parse(COMPLETE);
		expect(planEngine(db, alice.id, readEngineSettings(db), box, incomplete)).toEqual({ run: false, reason: 'built_in' });
		// Saving refuses a sending engine without consent; a row from before the consent still must not send.
		expect(planEngine(db, alice.id, { ...readEngineSettings(db), engine: 'openai' }, box, incomplete)).toEqual({ run: false, reason: 'consent_missing' });
		const row = configure({ engine: 'openai', consent: true });
		expect(planEngine(db, alice.id, row, box, complete)).toEqual({ run: false, reason: 'not_needed' });
		expect(planEngine(db, alice.id, row, box, incomplete)).toMatchObject({ run: true });
		expect(planEngine(db, alice.id, configure({ mode: 'always' }), box, complete)).toMatchObject({ run: true });
		registerEngine('openai', () => fakeEngine(async () => ANSWER, false));
		expect(planEngine(db, alice.id, row, box, incomplete)).toEqual({ run: false, reason: 'not_configured' });
		registerEngine('openai', null);
		expect(planEngine(db, alice.id, row, box, incomplete)).toEqual({ run: false, reason: 'unavailable' });
	});

	it('stops at the monthly and the daily limit', async () => {
		const row = configure({ engine: 'openai', consent: true, userDailyLimit: 1, monthlyLimit: 2 });
		const incomplete = parse(INCOMPLETE);
		const read = () => readWithEngine(db, alice.id, engine, imageOf(JPEG), { country: 'FR', language: 'fr', currency: 'EUR' }, incomplete, [], AbortSignal.timeout(1000));
		await read();
		expect(planEngine(db, alice.id, row, box, incomplete)).toEqual({ run: false, reason: 'daily_limit' });
		await readWithEngine(db, bob.id, engine, imageOf(JPEG), { country: 'FR', language: 'fr', currency: 'EUR' }, incomplete, [], AbortSignal.timeout(1000));
		expect(planEngine(db, bob.id, row, box, incomplete)).toEqual({ run: false, reason: 'monthly_limit' });
	});
});

describe('readWithEngine', () => {
	const hints = { country: 'FR', language: 'fr' as const, currency: 'EUR' };
	const lines = INCOMPLETE.map(text => ({ text, confidence: 90 }));

	it('reconciles a good answer and counts a success', async () => {
		const reading = await readWithEngine(db, alice.id, engine, imageOf(JPEG), hints, parse(INCOMPLETE), lines, AbortSignal.timeout(1000));
		expect(reading).toMatchObject({ ok: true, better: true, draft: { total: 6.5, itemsTotal: 6.5 } });
		expect(monthlyUsage(db, 'openai')).toMatchObject({ requests: 1, successes: 1 });
	});

	it('falls back on errors and nonsense, and counts a failure', async () => {
		for (const [answer, reason] of [
			[async () => { throw new EngineFailure('rate_limited'); }, 'rate_limited'],
			[async () => ({ items: 'none' }), 'invalid_answer'],
			[async () => ({ items: [] }), 'invalid_answer'],
			[async () => { throw new Error('socket hang up'); }, 'failed']
		] as const) {
			const reading = await readWithEngine(db, alice.id, fakeEngine(answer), imageOf(JPEG), hints, parse(INCOMPLETE), lines, AbortSignal.timeout(1000));
			expect(reading).toEqual({ ok: false, reason });
		}
		expect(monthlyUsage(db, 'openai')).toMatchObject({ requests: 4, failures: 4 });
	});

	it('writes the cause of a failure to the audit log', async () => {
		for (const code of ['timeout', 'busy', 'parse_error', 'oom'] as const) {
			const reading = await readWithEngine(db, alice.id, fakeEngine(async () => { throw new EngineFailure(code); }), imageOf(JPEG), hints, parse(INCOMPLETE), lines, AbortSignal.timeout(1000));
			expect(reading).toEqual({ ok: false, reason: code });
			expect(auditLog(db)[0]).toMatchObject({ action: 'engine_failed', userId: alice.id, detail: { engine: 'openai', reason: code } });
		}
		// A reading cut off by the time limit is a timeout, whatever the engine threw.
		const slow = fakeEngine(() => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('aborted')), 50)));
		expect(await readWithEngine(db, alice.id, slow, imageOf(JPEG), hints, parse(INCOMPLETE), lines, AbortSignal.timeout(10))).toEqual({ ok: false, reason: 'timeout' });
	});

	it('tells JPEG from PNG', () => {
		expect(imageOf(JPEG).mime).toBe('image/jpeg');
		expect(imageOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).mime).toBe('image/png');
	});
});

describe('scan with an engine job', () => {
	function scanEvent(session: string, poll: boolean) {
		const url = new URL('/api/shopping-hub/receipts/scan', 'http://localhost');
		const form = new FormData();
		form.set('image', new Blob([JPEG], { type: 'image/jpeg' }), 'receipt.jpg');
		form.set('country', 'FR');
		if (poll) form.set('poll', '1');
		return {
			params: {}, url, route: { id: null }, locals: {}, request: new Request(url, { method: 'POST', body: form }),
			cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} }, getClientAddress: () => '127.0.0.1'
		} as never;
	}
	const jobEvent = (session: string, id: string) => ({
		params: { id }, url: new URL(`/api/shopping-hub/receipts/scan/jobs/${id}`, 'http://localhost'), route: { id: null }, locals: {},
		request: new Request('http://localhost/'), cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never);
	const job = async (session: string, id: string) => {
		const response = await jobRoute.GET(jobEvent(session, id));
		return { status: response.status, body: await response.json() };
	};
	async function finished(session: string, id: string) {
		for (let attempt = 0; attempt < 50; attempt++) {
			const answer = await job(session, id);
			if (answer.body.status !== 'running') return answer;
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		throw new Error('job did not finish');
	}

	it('answers with the built-in reading at once and the better one through the job', async () => {
		configure({ engine: 'openai', consent: true });
		ocr.results.push(INCOMPLETE);
		const response = await scanRoute.POST(scanEvent(alice.session, true));
		const body = await response.json();
		expect(body.draft.items).toHaveLength(2);
		expect(body.job).toEqual({ id: expect.any(String), engine: 'openai' });
		const done = await finished(alice.session, body.job.id);
		expect(done.body).toMatchObject({ status: 'done', engine: 'openai', draft: { total: 6.5, itemsTotal: 6.5 } });
		expect(done.body.draft.items.map((item: { name: string; match: unknown }) => [item.name, item.match])).toEqual([['CAFE', null], ['THE VERT', null], ['SUCRE', null]]);
		// Another user never sees it.
		expect((await job(bob.session, body.job.id)).status).toBe(404);
	});

	it('starts no job without poll=1, for the built-in engine, or when the reading adds up', async () => {
		configure({ engine: 'openai', consent: true });
		ocr.results.push(INCOMPLETE, COMPLETE);
		expect((await (await scanRoute.POST(scanEvent(alice.session, false))).json()).job).toBeUndefined();
		expect((await (await scanRoute.POST(scanEvent(alice.session, true))).json()).job).toBeUndefined();
		configure({ engine: 'tesseract' });
		ocr.results.push(INCOMPLETE);
		expect((await (await scanRoute.POST(scanEvent(alice.session, true))).json()).job).toBeUndefined();
		expect(engine.calls).toBe(0);
	});

	it('sends a worse reading only to be looked at, with both measures', async () => {
		configure({ engine: 'openai', consent: true });
		engine = fakeEngine(async () => ({ ...ANSWER, items: [{ name: 'CAFE', amount: 3.1 }] }));
		ocr.results.push(INCOMPLETE);
		const body = await (await scanRoute.POST(scanEvent(alice.session, true))).json();
		expect(body.draft.items).toHaveLength(2);
		const done = (await finished(alice.session, body.job.id)).body;
		expect(done).toMatchObject({ status: 'done', better: false, quality: { items: 1, difference: 3.4, ocrItems: 2, ocrDifference: 2.2 } });
		expect(done.draft.items).toHaveLength(1);
		expect(monthlyUsage(db, 'openai')).toMatchObject({ requests: 1, fallbacks: 1 });
	});

	it('reports a fallback when the engine fails', async () => {
		configure({ engine: 'openai', consent: true });
		engine = fakeEngine(async () => { throw new EngineFailure('timeout'); });
		ocr.results.push(INCOMPLETE);
		const body = await (await scanRoute.POST(scanEvent(alice.session, true))).json();
		expect((await finished(alice.session, body.job.id)).body).toMatchObject({ status: 'fallback', reason: 'timeout', engine: 'openai' });
	});
});
