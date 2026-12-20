import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_MAX_TOKENS, LocalModelServer, applyLocalModelSettings, createLocalModelEngine, defaultLocalThreads, localModelFiles, localModelServer, parseLocalModel, setLocalModelServer, type LocalTarget } from './localModel';
import { EngineFailure, type EngineProgress } from './types';
import { engineFactory } from './orchestrator';
import { validateExtraction } from './schema';
import type { EngineSettingsRow } from './settings';
import { testReceiptImage } from './testReceipt';

const FAKE = fileURLToPath(new URL('./fixtures/fake-llama-server.mjs', import.meta.url));
let directory: string;
let files: { model: string; mmproj: string };
let servers: LocalModelServer[] = [];
const make = (options: ConstructorParameters<typeof LocalModelServer>[0] = {}) => {
	const server = new LocalModelServer({ binary: FAKE, healthIntervalMs: 20, loadTimeoutMs: 5_000, restartBaseMs: 30, threads: 2, ...options });
	servers.push(server);
	return server;
};
const getJson = (target: LocalTarget, pathname: string) => new Promise<any>((resolve, reject) => {
	const url = new URL(target.baseUrl + pathname);
	const req = request(url, { headers: { Authorization: `Bearer ${target.key}` } }, res => {
		let text = ''; res.on('data', chunk => text += chunk); res.on('end', () => resolve(JSON.parse(text)));
	});
	req.on('error', reject); req.end();
});
const until = async (check: () => boolean, ms = 3_000) => {
	const end = Date.now() + ms;
	while (!check()) { if (Date.now() > end) throw new Error('condition not met'); await new Promise(resolve => setTimeout(resolve, 20)); }
};

beforeEach(() => {
	directory = mkdtempSync(path.join(tmpdir(), 'groly-models-'));
	writeFileSync(path.join(directory, 'vision-q4.gguf'), 'model');
	writeFileSync(path.join(directory, 'mmproj-vision.gguf'), 'mmproj');
	files = { model: path.join(directory, 'vision-q4.gguf'), mmproj: path.join(directory, 'mmproj-vision.gguf') };
});
afterEach(async () => {
	await Promise.all(servers.map(server => server.stop()));
	servers = [];
	setLocalModelServer(null);
	rmSync(directory, { recursive: true, force: true });
});

describe('the chosen model pair', () => {
	it('is stored as two file names and found in the models folder', () => {
		expect(parseLocalModel('vision-q4.gguf:mmproj-vision.gguf')).toEqual({ model: 'vision-q4.gguf', mmproj: 'mmproj-vision.gguf' });
		for (const bad of [null, '', 'a.gguf', '../a.gguf:b.gguf', 'a.gguf:a.gguf', 'a.bin:b.gguf', 'dir/a.gguf:b.gguf']) expect(parseLocalModel(bad), String(bad)).toBeNull();
		expect(localModelFiles({ localModel: 'vision-q4.gguf:mmproj-vision.gguf' }, directory)).toEqual(files);
		expect(localModelFiles({ localModel: 'gone.gguf:mmproj-vision.gguf' }, directory)).toBeNull();
	});
});

describe('llama-server process', () => {
	it('starts on demand on 127.0.0.1 with a random key, minimal environment and the model pair', async () => {
		const server = make();
		expect(server.status().state).toBe('off');
		const target = await server.ensure(files);
		expect(server.status().state).toBe('ready');
		expect(target.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/u);
		const info = await getJson(target, '/info');
		expect(info.args).toEqual(expect.arrayContaining(['--host', '127.0.0.1', '--model', files.model, '--mmproj', files.mmproj, '-t', '2', '-tb', '2', '--parallel', '1']));
		expect(info.args.join(' ')).not.toContain(target.key);
		expect(info.env.filter((name: string) => !name.startsWith('__CF') && name !== 'PWD' && name !== 'SHLVL' && name !== '_')).toEqual(['HOME', 'LLAMA_API_KEY', 'PATH']);
		// The same files reuse the running process.
		expect(await server.ensure(files)).toBe(target);
	});

	it('stops after the idle time in "on demand" mode', async () => {
		const server = make({ idleMs: 150 });
		server.configure('on_demand', files);
		await server.use(files, async () => 'done');
		expect(server.status().state).toBe('ready');
		await until(() => server.status().state === 'off');
	});

	it('restarts after a crash in "always on" mode, with growing pauses', async () => {
		const server = make();
		server.configure('always_on', files);
		await until(() => server.status().state === 'ready');
		const first = await server.ensure(files);
		const pid = (await getJson(first, '/info')).pid;
		await getJson(first, '/crash').catch(() => null);
		await until(() => server.status().state === 'failed' || server.status().state === 'loading');
		await until(() => server.status().state === 'ready');
		const second = await server.ensure(files);
		expect((await getJson(second, '/info')).pid).not.toBe(pid);
		expect(second.key).not.toBe(first.key);
	});

	it('reports a process that does not come up', async () => {
		const broken = path.join(directory, 'broken-server.sh');
		writeFileSync(broken, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
		const server = make({ binary: broken });
		await expect(server.ensure(files)).rejects.toMatchObject({ code: 'unavailable' });
		expect(server.status().state).toBe('failed');
	});

	it('serves one request at a time', async () => {
		const server = make();
		const engineRow = { engine: 'local_model', localModel: 'vision-q4.gguf:mmproj-vision.gguf', localProcessMode: 'on_demand' } as EngineSettingsRow;
		setLocalModelServer(server);
		const engine = createLocalModelEngine(engineRow, null, directory);
		const answers = await Promise.all([1, 2, 3].map(() => engine.extract(testReceiptImage(), { country: null, language: 'en', currency: 'EUR' }, AbortSignal.timeout(5_000))));
		expect(answers.map(answer => validateExtraction(answer)?.storeName)).toEqual(['GROLY TEST MARKET', 'GROLY TEST MARKET', 'GROLY TEST MARKET']);
		expect(validateExtraction(answers[0])?.items).toHaveLength(4);
	});

	it('follows the saved settings and is the registered engine', async () => {
		const server = make();
		setLocalModelServer(server);
		const row = { engine: 'local_model', localModel: 'vision-q4.gguf:mmproj-vision.gguf', localProcessMode: 'always_on' } as EngineSettingsRow;
		applyLocalModelSettings(row, directory);
		await until(() => localModelServer().status().state === 'ready');
		applyLocalModelSettings({ ...row, engine: 'tesseract' }, directory);
		await until(() => localModelServer().status().state === 'off');
		expect(createLocalModelEngine({ ...row, localModel: null }, null, directory).available()).toEqual({ ok: false, reason: 'not_configured' });
		expect(engineFactory('local_model')).toBe(createLocalModelEngine);
	});

	it('runs on half the CPU threads (1 to 4) unless the admin chose a number, and restarts with a new one', async () => {
		expect([1, 2, 3, 4, 8, 32].map(count => defaultLocalThreads(count))).toEqual([1, 1, 1, 2, 4, 4]);
		const server = make({ threads: undefined });
		server.setThreads(3);
		const first = await server.ensure(files);
		expect((await getJson(first, '/info')).args).toEqual(expect.arrayContaining(['-t', '3', '-tb', '3']));
		expect(server.status().threads).toBe(3);
		server.configure('always_on', files);
		server.setThreads(1);
		await until(() => server.status().state === 'off' || server.status().state === 'loading', 5_000);
		const second = await server.ensure(files);
		expect((await getJson(second, '/info')).args).toEqual(expect.arrayContaining(['-t', '1', '-tb', '1']));
		server.setThreads(null);
		expect(server.status().threads).toBe(defaultLocalThreads());
	});

	it('streams the answer with room for long receipts and reports the items as they are written', async () => {
		const server = make();
		setLocalModelServer(server);
		const engine = createLocalModelEngine({ engine: 'local_model', localModel: 'vision-q4.gguf:mmproj-vision.gguf', localProcessMode: 'on_demand' } as EngineSettingsRow, null, directory);
		const seen: EngineProgress[] = [];
		const answer = await engine.extract(testReceiptImage(), { country: null, language: 'en', currency: 'EUR' }, AbortSignal.timeout(5_000), progress => seen.push({ ...progress }));
		expect(validateExtraction(answer)?.items).toHaveLength(4);
		const target = await server.ensure(files);
		expect(await getJson(target, '/last')).toMatchObject({ stream: true, max_tokens: LOCAL_MAX_TOKENS });
		expect(LOCAL_MAX_TOKENS).toBe(2048);
		expect(seen[0].phase).toBe('loading_model');
		const writing = seen.filter(progress => progress.phase === 'generating_items');
		expect(writing.length).toBeGreaterThan(10);
		const counts = writing.map(progress => progress.itemsSoFar!);
		expect(counts).toEqual([...counts].sort((a, b) => a - b));
		expect(counts.at(-1)).toBe(4);
		expect(writing.at(-1)!.tokens).toBeGreaterThan(20);
		expect(seen.at(-1)).toMatchObject({ phase: 'validating', itemsSoFar: 4 });
	});

	it('shares one queue between scans and tests and refuses more than it can hold as busy', async () => {
		const server = make();
		let release!: () => void;
		const first = server.use(files, () => new Promise<string>(resolve => { release = () => resolve('first'); }));
		await until(() => Boolean(release));
		const queued = [1, 2, 3, 4].map(index => server.use(files, async () => `queued ${index}`));
		await expect(server.use(files, async () => 'too many')).rejects.toMatchObject({ code: 'busy' });
		release();
		expect(await first).toBe('first');
		expect(await Promise.all(queued)).toEqual(['queued 1', 'queued 2', 'queued 3', 'queued 4']);
	});

	it('gives the slot back after an error, a timeout or an aborted wait, so the next reading runs', async () => {
		const server = make();
		await expect(server.use(files, async () => { throw new EngineFailure('parse_error'); })).rejects.toMatchObject({ code: 'parse_error' });
		await expect(server.use(files, async () => { throw new EngineFailure('timeout'); })).rejects.toMatchObject({ code: 'timeout' });
		expect(await server.use(files, async () => 'after errors')).toBe('after errors');
		// A request that disconnects while it waits leaves the queue.
		let release!: () => void;
		const first = server.use(files, () => new Promise<string>(resolve => { release = () => resolve('first'); }));
		await until(() => Boolean(release));
		const gone = new AbortController();
		const waiting = server.use(files, async () => 'never', gone.signal);
		gone.abort();
		await expect(waiting).rejects.toMatchObject({ code: 'timeout' });
		const next = server.use(files, async () => 'next');
		release();
		expect([await first, await next]).toEqual(['first', 'next']);
		expect(await server.use(files, async () => 'free again')).toBe('free again');
	});

	it('names a crash for lack of memory as oom', async () => {
		writeFileSync(files.model, 'oom');
		const server = make();
		setLocalModelServer(server);
		const engine = createLocalModelEngine({ engine: 'local_model', localModel: 'vision-q4.gguf:mmproj-vision.gguf', localProcessMode: 'on_demand' } as EngineSettingsRow, null, directory);
		await expect(engine.extract(testReceiptImage(), { country: null, language: 'en', currency: 'EUR' }, AbortSignal.timeout(5_000))).rejects.toMatchObject({ code: 'oom' });
	});
});
