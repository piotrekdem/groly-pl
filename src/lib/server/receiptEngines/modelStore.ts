// Model files in <data>/models: downloaded from the catalog or copied in by the admin
// (volume, Samba share). The list shows each file's size and SHA-256; a file whose
// checksum matches the catalog is "verified", any other one is "own, unverified".
// Checksums are computed on "Refresh list" and kept per name, size and time.
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { catalogFileBySha } from './modelCatalog';

export const PARTIAL_DIR = '.partial';
const HASH_CACHE = '.sha256.json';
const FILE_NAME = /^[\p{L}\p{N}._+-]+\.gguf$/iu;

export type ModelFile = {
	name: string;
	size: number;
	role: 'model' | 'mmproj';
	sha256: string | null;
	/** The catalog model this file belongs to, when its checksum matches. */
	catalogId: string | null;
};

type HashCache = Record<string, { size: number; mtimeMs: number; sha256: string }>;

export const isModelFileName = (name: string) => FILE_NAME.test(name);
export const roleOf = (name: string): 'model' | 'mmproj' => /^mmproj/iu.test(name) ? 'mmproj' : 'model';

export function ensureModelsDirectory(directory: string): void {
	mkdirSync(path.join(directory, PARTIAL_DIR), { recursive: true, mode: 0o755 });
}

function readCache(directory: string): HashCache {
	try { return JSON.parse(readFileSync(path.join(directory, HASH_CACHE), 'utf8')) as HashCache; } catch { return {}; }
}

function writeCache(directory: string, cache: HashCache): void {
	const file = path.join(directory, HASH_CACHE);
	writeFileSync(`${file}.tmp`, JSON.stringify(cache));
	renameSync(`${file}.tmp`, file);
}

export function sha256File(file: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const hash = createHash('sha256');
		createReadStream(file).on('data', chunk => hash.update(chunk)).on('error', reject).on('end', () => resolve(hash.digest('hex')));
	});
}

/** The .gguf files in the folder; with `hash`, checksums missing from the cache are computed. */
export async function listModelFiles(directory: string, hash = false): Promise<ModelFile[]> {
	let names: string[];
	try { names = readdirSync(directory); } catch { return []; }
	const cache = readCache(directory);
	let changed = false;
	const files: ModelFile[] = [];
	for (const name of names.filter(isModelFileName).sort((a, b) => a.localeCompare(b))) {
		const full = path.join(directory, name);
		let stat;
		try { stat = statSync(full); } catch { continue; }
		if (!stat.isFile()) continue;
		let entry = cache[name];
		if (entry && (entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs)) entry = undefined as never;
		if (!entry && hash) {
			entry = { size: stat.size, mtimeMs: stat.mtimeMs, sha256: await sha256File(full) };
			cache[name] = entry;
			changed = true;
		}
		const sha256 = entry?.sha256 ?? null;
		const known = sha256 ? catalogFileBySha(sha256) : null;
		files.push({ name, size: stat.size, role: known?.file.role ?? roleOf(name), sha256, catalogId: known && known.file.size === stat.size ? known.model.id : null });
	}
	for (const name of Object.keys(cache)) if (!files.some(file => file.name === name)) { delete cache[name]; changed = true; }
	if (changed) writeCache(directory, cache);
	return files;
}

/** Records a checksum computed while downloading, so the list need not read the file again. */
export function rememberHash(directory: string, name: string, sha256: string): void {
	const stat = statSync(path.join(directory, name));
	const cache = readCache(directory);
	cache[name] = { size: stat.size, mtimeMs: stat.mtimeMs, sha256 };
	writeCache(directory, cache);
}

/** Deletes one model file (by plain file name, never a path). */
export function deleteModelFile(directory: string, name: string): boolean {
	if (!isModelFileName(name)) return false;
	try {
		if (!statSync(path.join(directory, name)).isFile()) return false;
	} catch { return false; }
	rmSync(path.join(directory, name));
	const cache = readCache(directory);
	if (cache[name]) { delete cache[name]; writeCache(directory, cache); }
	return true;
}

/** Free bytes on the volume of the folder. */
export function freeSpace(directory: string): number {
	const stats = statfsSync(directory);
	return Number(stats.bavail) * Number(stats.bsize);
}
