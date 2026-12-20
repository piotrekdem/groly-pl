// Engine 2: a vision model on this server, run by llama-server (shipped in the
// image; the model is downloaded by an admin into <data>/models). The process listens
// on 127.0.0.1 only, on a random port, with a random API key, minimal environment,
// one request at a time (receipt scans and the admin's "Test" share the queue), on a
// limited number of CPU threads so that the host stays responsive. "on_demand" starts it with the first receipt and stops it
// after 10 minutes without use; "always_on" starts it with the app and restarts it
// after a crash, waiting longer each time. It is spoken to with the same adapter as
// any OpenAI-compatible service.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import path from 'node:path';
import type { SecretBox } from '#lib/server/secretBox';
import { localModelMemory } from './memory';
import { chatExtract } from './openaiCompatible';
import { registerEngine } from './orchestrator';
import type { EngineSettingsRow } from './settings';
import { EngineFailure, type ProgressReport, type ReceiptEngine } from './types';

export type LocalModelState = 'off' | 'loading' | 'ready' | 'failed';
export type LocalModelFiles = { model: string; mmproj: string };
export type ProcessMode = 'on_demand' | 'always_on';
export type LocalTarget = { baseUrl: string; key: string };

export const IDLE_MS = 10 * 60_000;
export const LOAD_TIMEOUT_MS = 300_000;
/** One reading on an older CPU can take minutes: the request may run up to 10 minutes. */
export const LOCAL_REQUEST_TIMEOUT_MS = 10 * 60_000;
/** Room for the JSON of a long receipt (20–60 items) without cutting it off. */
export const LOCAL_MAX_TOKENS = 2048;
const OOM = /out of memory|failed to allocate|bad_alloc|cannot allocate|alloc(?:ation)? failed|oom/iu;
const MAX_RESTART_MS = 5 * 60_000;
const MAX_WAITING = 4;
const FILE_NAME = /^[\p{L}\p{N}._+-]+\.gguf$/iu;

/** Half of the CPU threads, 1 to 4: the model reads, the rest of the server keeps working. */
export function defaultLocalThreads(count = cpus().length): number {
	return Math.max(1, Math.min(4, Math.floor(count / 2)));
}

/** Models live on the data volume, next to the database. */
export function modelsDirectory(dbPath = process.env.DATABASE_URL ?? './data/groly.db'): string {
	return path.join(path.dirname(dbPath), 'models');
}

/** The chosen pair as stored in the settings: "model.gguf:mmproj.gguf" (file names only). */
export function parseLocalModel(value: string | null | undefined): LocalModelFiles | null {
	const parts = (value ?? '').split(':');
	if (parts.length !== 2 || !parts.every(part => FILE_NAME.test(part)) || parts[0] === parts[1]) return null;
	return { model: parts[0], mmproj: parts[1] };
}

export function localModelValue(files: LocalModelFiles): string {
	return `${files.model}:${files.mmproj}`;
}

/** Absolute paths of the chosen pair when both files are there. */
export function localModelFiles(row: Pick<EngineSettingsRow, 'localModel'>, directory = modelsDirectory()): LocalModelFiles | null {
	const chosen = parseLocalModel(row.localModel);
	if (!chosen) return null;
	const files = { model: path.join(directory, chosen.model), mmproj: path.join(directory, chosen.mmproj) };
	try {
		return statSync(files.model).isFile() && statSync(files.mmproj).isFile() ? files : null;
	} catch {
		return null;
	}
}

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const port = (server.address() as { port: number }).port;
			server.close(() => resolve(port));
		});
	});
}

function healthy(port: number): Promise<boolean> {
	return new Promise(resolve => {
		const req = request({ host: '127.0.0.1', port, path: '/health', method: 'GET', timeout: 2_000 }, response => {
			response.resume();
			resolve(response.statusCode === 200);
		});
		req.on('timeout', () => req.destroy());
		req.on('error', () => resolve(false));
		req.end();
	});
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export type LocalModelOptions = {
	binary?: string;
	idleMs?: number;
	loadTimeoutMs?: number;
	healthIntervalMs?: number;
	restartBaseMs?: number;
	threads?: number;
	contextSize?: number;
};

export class LocalModelServer {
	private state: LocalModelState = 'off';
	private since = Date.now();
	private child: ChildProcess | null = null;
	private files: LocalModelFiles | null = null;
	private target: LocalTarget | null = null;
	private starting: Promise<LocalTarget> | null = null;
	private mode: ProcessMode | null = null;
	private idleTimer: NodeJS.Timeout | null = null;
	private restartTimer: NodeJS.Timeout | null = null;
	private restarts = 0;
	private busy = false;
	private waiting: Array<() => void> = [];
	private stopping = false;
	private threads: number | null = null;
	private running: { threads: number } | null = null;
	private restartPending = false;
	private stderrTail = '';
	private lastExit: { oom: boolean; at: number } | null = null;

	constructor(private readonly options: LocalModelOptions = {}) {}

	status(): { state: LocalModelState; since: number; mode: ProcessMode | null; threads: number } {
		return { state: this.state, since: this.since, mode: this.mode, threads: this.threadCount() };
	}

	/** Threads for -t / -tb: the admin's choice, else the option, else half the CPU (1–4). */
	threadCount(): number {
		return this.threads ?? this.options.threads ?? defaultLocalThreads();
	}

	/** The admin changed the thread count: a running model restarts with it (after the current reading). */
	setThreads(threads: number | null): void {
		this.threads = threads;
		if (!this.running || this.running.threads === this.threadCount()) return;
		if (this.busy) { this.restartPending = true; return; }
		this.restart();
	}

	private restart() {
		this.restartPending = false;
		const files = this.files;
		void this.stop().then(() => {
			if (this.mode === 'always_on' && files) this.ensure(files).catch(() => this.scheduleRestart());
		});
	}

	private setState(state: LocalModelState) {
		if (this.state !== state) { this.state = state; this.since = Date.now(); }
	}

	private binary() { return this.options.binary ?? process.env.LLAMA_SERVER_BIN ?? 'llama-server'; }

	/** Starts the process for these files (or reuses it) and waits until the model is loaded. */
	ensure(files: LocalModelFiles): Promise<LocalTarget> {
		const same = this.files?.model === files.model && this.files?.mmproj === files.mmproj;
		if (same && this.state === 'ready' && this.target) return Promise.resolve(this.target);
		if (same && this.starting) return this.starting;
		if (!same && (this.child || this.starting)) this.kill();
		this.files = files;
		this.starting = this.launch(files).finally(() => { this.starting = null; });
		return this.starting;
	}

	private async launch(files: LocalModelFiles): Promise<LocalTarget> {
		this.stopping = false;
		this.setState('loading');
		const port = await freePort();
		const key = randomBytes(24).toString('base64url');
		const threads = this.threadCount();
		// -t: threads for generating, -tb: for reading the prompt and the image; both capped.
		const args = ['--host', '127.0.0.1', '--port', String(port), '--model', files.model, '--mmproj', files.mmproj,
			'-t', String(threads), '-tb', String(threads), '--ctx-size', String(this.options.contextSize ?? 8192), '--parallel', '1', '--no-webui'];
		// Minimal environment: no proxies or credentials; the key goes by variable, not on the command line.
		const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', LLAMA_API_KEY: key };
		const child = spawn(this.binary(), args, { stdio: ['ignore', 'ignore', 'pipe'], env, shell: false });
		this.child = child;
		this.running = { threads };
		this.stderrTail = '';
		// Only the last few lines are kept, to tell an out-of-memory crash; never logged.
		child.stderr?.on('data', (chunk: Buffer) => { this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4096); });
		const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
		child.once('error', () => { /* reported through 'exit' or the load timeout */ });
		child.once('exit', () => this.onExit(child));
		const deadline = Date.now() + (this.options.loadTimeoutMs ?? LOAD_TIMEOUT_MS);
		let gone = false;
		void exited.then(() => { gone = true; });
		while (Date.now() < deadline && !gone && this.child === child) {
			if (await healthy(port)) {
				this.target = { baseUrl: `http://127.0.0.1:${port}/v1`, key };
				this.setState('ready');
				this.restarts = 0;
				this.touch();
				return this.target;
			}
			await sleep(this.options.healthIntervalMs ?? 500);
		}
		if (this.child === child) { this.kill(); this.setState('failed'); }
		if (gone && this.lastExit?.oom) throw new EngineFailure('oom', 'load');
		if (!gone) throw new EngineFailure('timeout', 'load_timeout');
		throw new EngineFailure('unavailable', 'exited');
	}

	private onExit(child: ChildProcess) {
		if (this.child !== child) return;
		// Killed by the kernel (SIGKILL we did not send) or an allocation failure in its log.
		this.lastExit = { oom: (child.signalCode === 'SIGKILL' && !this.stopping) || OOM.test(this.stderrTail), at: Date.now() };
		this.child = null;
		this.running = null;
		this.target = null;
		if (this.stopping) { this.setState('off'); return; }
		this.setState('failed');
		if (this.mode === 'always_on' && this.files) this.scheduleRestart();
	}

	private scheduleRestart() {
		if (this.restartTimer) return;
		const wait = Math.min(MAX_RESTART_MS, (this.options.restartBaseMs ?? 1_000) * 2 ** this.restarts++);
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			if (this.mode === 'always_on' && this.files && !this.child) this.ensure(this.files).catch(() => this.scheduleRestart());
		}, wait);
		this.restartTimer.unref?.();
	}

	/** "on_demand": stop after the idle time since the last use. */
	private touch() {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = null;
		if (this.mode === 'always_on') return;
		this.idleTimer = setTimeout(() => { if (!this.busy) void this.stop(); else this.touch(); }, this.options.idleMs ?? IDLE_MS);
		this.idleTimer.unref?.();
	}

	/**
	 * One request at a time, for scans and tests alike; a few may wait, more are refused.
	 * The slot is given back in `finally`, after a success, an error, a timeout or an
	 * aborted (disconnected) request alike; a waiter woken up checks it is free again.
	 */
	async use<T>(files: LocalModelFiles, work: (target: LocalTarget) => Promise<T>, signal?: AbortSignal): Promise<T> {
		if (this.busy && this.waiting.length >= MAX_WAITING) throw new EngineFailure('busy', 'queue_full');
		while (this.busy) {
			if (signal?.aborted) throw new EngineFailure('timeout');
			await new Promise<void>((resolve, reject) => {
				const wake = () => { signal?.removeEventListener('abort', abort); resolve(); };
				const abort = () => { this.waiting = this.waiting.filter(entry => entry !== wake); reject(new EngineFailure('timeout')); };
				this.waiting.push(wake);
				signal?.addEventListener('abort', abort, { once: true });
			});
		}
		this.busy = true;
		try {
			const target = await this.ensure(files);
			const child = this.child;
			try {
				return await work(target);
			} catch (error) {
				// A cut connection may be the process dying: give its exit a moment to arrive.
				if (child && child.exitCode === null && child.signalCode === null && error instanceof EngineFailure && error.code === 'network') {
					await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(1_500)]);
				}
				// The process died under the request: out of memory when its exit says so.
				if (child && this.child !== child && this.lastExit?.oom) throw new EngineFailure('oom');
				throw error;
			}
		} finally {
			this.busy = false;
			if (this.restartPending) this.restart();
			else this.touch();
			this.waiting.shift()?.();
		}
	}

	/** Applies the saved settings: "always_on" keeps it running, anything else lets it stop when idle. */
	configure(mode: ProcessMode | null, files: LocalModelFiles | null): void {
		this.mode = mode;
		if (!mode || !files) { void this.stop(); return; }
		if (mode === 'always_on') this.ensure(files).catch(() => this.scheduleRestart());
		else if (this.state === 'ready') this.touch();
	}

	private kill() {
		this.stopping = true;
		const child = this.child;
		if (!child) return;
		child.kill('SIGTERM');
		const force = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5_000);
		force.unref?.();
	}

	/** On app exit: no waiting, the signal is sent at once. */
	killNow(): void {
		this.stopping = true;
		this.child?.kill('SIGTERM');
	}

	async stop(): Promise<void> {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		if (this.restartTimer) clearTimeout(this.restartTimer);
		this.idleTimer = this.restartTimer = null;
		const child = this.child;
		this.kill();
		this.target = null;
		if (child && child.exitCode === null && child.signalCode === null) await new Promise(resolve => child.once('exit', resolve));
		// A new process may have started meanwhile (a queued reading): its state stays.
		if (!this.child && !this.starting) this.setState('off');
	}
}

let instance: LocalModelServer | null = null;

export function localModelServer(): LocalModelServer {
	if (!instance) {
		instance = new LocalModelServer();
		// The model process never outlives the app.
		process.once('exit', () => instance?.killNow());
	}
	return instance;
}

/** Tests only. */
export function setLocalModelServer(server: LocalModelServer | null): void {
	instance = server;
}

/** Runs the saved settings: called at startup and after every settings change. */
export function applyLocalModelSettings(row: EngineSettingsRow, directory = modelsDirectory(), threads?: number | null): void {
	const files = row.engine === 'local_model' ? localModelFiles(row, directory) : null;
	if (threads !== undefined && (files || instance)) localModelServer().setThreads(threads);
	if (!files && !instance) return;
	localModelServer().configure(files ? row.localProcessMode : null, files);
}

export function createLocalModelEngine(row: EngineSettingsRow, _box: SecretBox | null, directory = modelsDirectory()): ReceiptEngine {
	const files = localModelFiles(row, directory);
	return {
		id: 'local_model',
		available() {
			if (!files) return { ok: false, reason: 'not_configured' };
			if (!localModelMemory().enough) return { ok: false, reason: 'unavailable' };
			if (!existsSync(files.model)) return { ok: false, reason: 'not_configured' };
			return { ok: true };
		},
		extract(image, hints, signal, progress?: ProgressReport) {
			if (!files) throw new EngineFailure('not_configured');
			// Waiting in the queue and loading the model come first.
			progress?.({ phase: 'loading_model', tokens: null, itemsSoFar: null });
			return localModelServer().use(files, target =>
				chatExtract({ baseUrl: target.baseUrl, model: 'local', key: target.key, policy: { allowLoopback: true } }, image, hints, signal,
					{ stream: true, maxTokens: LOCAL_MAX_TOKENS, totalTimeoutMs: LOCAL_REQUEST_TIMEOUT_MS, progress, sharedQueue: true }), signal);
		}
	};
}

registerEngine('local_model', createLocalModelEngine);
