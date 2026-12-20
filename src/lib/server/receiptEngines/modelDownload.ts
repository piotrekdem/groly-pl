// "Download model": the files of one catalog model, in the background, into
// <models>/.partial/, resumed with Range after an interruption, checked against
// size and SHA-256, and only then moved into place with an atomic rename. Free space
// is checked before it starts. Only catalog addresses are fetched (https, public
// addresses, DNS pinned per connection); the CDN redirects of the model host are
// followed, each one checked again. One download at a time; it can be cancelled.
import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { pinnedLookup } from '#lib/server/publicNetwork';
import { resolvePublicUrl } from '#lib/server/recipeImportSecurity';
import { catalogModel, type CatalogFile, type CatalogModel } from './modelCatalog';
import { PARTIAL_DIR, ensureModelsDirectory, freeSpace as volumeFreeSpace, listModelFiles, rememberHash } from './modelStore';

export type DownloadStatus = 'downloading' | 'verifying' | 'done' | 'failed' | 'cancelled';
export type DownloadError = 'not_enough_space' | 'network' | 'http_status' | 'size_mismatch' | 'checksum_mismatch' | 'url_not_allowed' | 'too_many_redirects' | 'busy';
export type DownloadProgress = {
	modelId: string; status: DownloadStatus; file: string; received: number; total: number; startedAt: number; error?: DownloadError;
};

type Target = { url: URL; addresses: Array<{ address: string; family: number }> };
export type DownloadOptions = {
	/** Checks and resolves each address (default: https and public addresses only). */
	target?: (raw: string) => Promise<Target | null>;
	freeSpace?: (directory: string) => number;
	idleTimeoutMs?: number;
	onDone?: (model: CatalogModel) => void;
	/** Tests only: another catalog. */
	catalog?: (id: string) => CatalogModel | null;
};

const MARGIN_BYTES = 64 * 1024 * 1024;
const MAX_REDIRECTS = 5;

async function publicHttpsTarget(raw: string): Promise<Target | null> {
	const target = await resolvePublicUrl(raw);
	return target && target.url.protocol === 'https:' ? target : null;
}

class DownloadFailure extends Error {
	constructor(readonly code: DownloadError) { super(code); }
}

function hashFile(file: string, hash: Hash): Promise<void> {
	return new Promise((resolve, reject) => {
		createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve());
	});
}

export class ModelDownloads {
	private progress: DownloadProgress | null = null;
	private controller: AbortController | null = null;
	private running: Promise<void> | null = null;

	constructor(private readonly directory: string, private readonly options: DownloadOptions = {}) {}

	status(): DownloadProgress | null {
		return this.progress ? { ...this.progress } : null;
	}

	/** Bytes still to download for this model (installed files and partial bytes count as done). */
	private async remaining(model: CatalogModel): Promise<CatalogFile[]> {
		const installed = await listModelFiles(this.directory, false);
		return model.files.filter(file => !installed.some(entry => entry.name === file.name && entry.size === file.size && entry.sha256 === file.sha256));
	}

	/** Starts downloading a catalog model; answers an error code when it cannot start. */
	async start(modelId: string): Promise<{ ok: true } | { ok: false; error: DownloadError | 'unknown_model' }> {
		const model = (this.options.catalog ?? catalogModel)(modelId);
		if (!model) return { ok: false, error: 'unknown_model' };
		if (this.progress && (this.progress.status === 'downloading' || this.progress.status === 'verifying')) return { ok: false, error: 'busy' };
		ensureModelsDirectory(this.directory);
		const files = await this.remaining(model);
		const partial = (file: CatalogFile) => { try { return Math.min(file.size, statSync(this.partialPath(file)).size); } catch { return 0; } };
		const needed = files.reduce((sum, file) => sum + file.size - partial(file), 0);
		if (needed > 0 && (this.options.freeSpace ?? volumeFreeSpace)(this.directory) < needed + MARGIN_BYTES) return { ok: false, error: 'not_enough_space' };
		const total = model.files.reduce((sum, file) => sum + file.size, 0);
		const done = model.files.filter(file => !files.includes(file)).reduce((sum, file) => sum + file.size, 0);
		this.progress = { modelId, status: 'downloading', file: files[0]?.name ?? model.files[0].name, received: done, total, startedAt: Date.now() };
		this.controller = new AbortController();
		const signal = this.controller.signal;
		this.running = (async () => {
			try {
				for (const file of files) await this.fetchFile(file, signal);
				this.progress = { ...this.progress!, status: 'done', received: total };
				this.options.onDone?.(model);
			} catch (error) {
				if (signal.aborted) {
					for (const file of files) rmSync(this.partialPath(file), { force: true });
					this.progress = { ...this.progress!, status: 'cancelled' };
				} else {
					this.progress = { ...this.progress!, status: 'failed', error: error instanceof DownloadFailure ? error.code : 'network' };
				}
			} finally {
				this.controller = null;
			}
		})();
		return { ok: true };
	}

	/** Waits for the running download (tests). */
	async settled(): Promise<void> { await this.running; }

	cancel(): boolean {
		if (!this.controller) return false;
		this.controller.abort();
		return true;
	}

	private partialPath(file: CatalogFile) { return path.join(this.directory, PARTIAL_DIR, file.name); }

	private async fetchFile(file: CatalogFile, signal: AbortSignal): Promise<void> {
		const partial = this.partialPath(file);
		let have = existsSync(partial) ? statSync(partial).size : 0;
		if (have > file.size) { rmSync(partial); have = 0; }
		const before = this.progress!.received;
		this.progress = { ...this.progress!, file: file.name, status: 'downloading', received: before + have };
		// The bytes already there are hashed first, so the connection is never left idle.
		let hash = createHash('sha256');
		if (have > 0) await hashFile(partial, hash);
		if (have < file.size) {
			const response = await this.open(file.url, have, signal);
			if (have > 0 && response.statusCode !== 206) {
				// The server ignored the range: start over, with a fresh checksum.
				have = 0;
				hash = createHash('sha256');
			}
			await this.write(response, partial, have > 0 ? 'a' : 'w', hash, file, have, before, signal);
		}
		this.progress = { ...this.progress!, status: 'verifying' };
		if (statSync(partial).size !== file.size) { rmSync(partial, { force: true }); throw new DownloadFailure('size_mismatch'); }
		if (hash.digest('hex') !== file.sha256) { rmSync(partial, { force: true }); throw new DownloadFailure('checksum_mismatch'); }
		renameSync(partial, path.join(this.directory, file.name));
		rememberHash(this.directory, file.name, file.sha256);
		this.progress = { ...this.progress!, received: before + file.size };
	}

	private write(response: IncomingMessage, partial: string, flags: 'a' | 'w', hash: Hash, file: CatalogFile, have: number, before: number, signal: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			const out = createWriteStream(partial, { flags });
			let size = have;
			const fail = (error: unknown) => { response.destroy(); out.destroy(); reject(error); };
			const abort = () => fail(new DownloadFailure('network'));
			signal.addEventListener('abort', abort, { once: true });
			out.on('close', () => signal.removeEventListener('abort', abort));
			response.on('data', (chunk: Buffer) => {
				size += chunk.length;
				if (size > file.size) { fail(new DownloadFailure('size_mismatch')); return; }
				hash.update(chunk);
				if (!out.write(chunk)) response.pause();
				this.progress = { ...this.progress!, received: before + size };
			});
			out.on('drain', () => response.resume());
			response.on('error', fail);
			out.on('error', fail);
			let ended = false;
			response.on('end', () => { ended = true; out.end(() => resolve()); });
			// A connection cut short keeps its bytes in .partial for the next try.
			response.on('close', () => { if (!ended) fail(new DownloadFailure('network')); });
		});
	}

	/** GET with a Range from `offset`, following up to 5 checked redirects. */
	private async open(raw: string, offset: number, signal: AbortSignal): Promise<IncomingMessage> {
		let current = raw;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			const target = await (this.options.target ?? publicHttpsTarget)(current);
			if (!target) throw new DownloadFailure('url_not_allowed');
			const response = await new Promise<IncomingMessage>((resolve, reject) => {
				const send = target.url.protocol === 'https:' ? httpsRequest : httpRequest;
				const req = send(target.url, {
					agent: false, lookup: pinnedLookup(target.addresses), signal,
					headers: { 'User-Agent': 'Groly/1.0', Accept: '*/*', 'Accept-Encoding': 'identity', ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}) }
				}, resolve);
				req.setTimeout(this.options.idleTimeoutMs ?? 60_000, () => req.destroy(new DownloadFailure('network')));
				req.on('error', error => reject(error instanceof DownloadFailure ? error : new DownloadFailure('network')));
				req.end();
			});
			const status = response.statusCode ?? 0;
			if ([301, 302, 303, 307, 308].includes(status)) {
				const location = response.headers.location;
				response.resume();
				if (!location) throw new DownloadFailure('http_status');
				current = new URL(location, target.url).href;
				continue;
			}
			if (status !== 200 && status !== 206) { response.resume(); throw new DownloadFailure('http_status'); }
			return response;
		}
		throw new DownloadFailure('too_many_redirects');
	}
}
