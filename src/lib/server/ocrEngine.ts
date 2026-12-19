// Local OCR for receipt photos. Runs the Tesseract binary installed in the
// container (see Dockerfile): the image goes in on stdin, TSV comes back on
// stdout. Nothing is written to disk, no network is used, and the image is not
// kept or logged after the call.
import { spawn } from 'node:child_process';
import { languageOfCountry } from '#lib/receipts/detect';
import { groupWordsIntoLines } from '#lib/receipts/ocrLines';
import type { ReceiptTextLine } from '#lib/receipts/common';

export const OCR_LANGUAGES = ['pol', 'fra', 'eng', 'deu'] as const;
export type OcrLanguage = typeof OCR_LANGUAGES[number];

export type OcrErrorCode = 'ocr_unavailable' | 'ocr_timeout' | 'ocr_failed' | 'ocr_busy';

export class OcrError extends Error {
	constructor(public code: OcrErrorCode, message: string = code) {
		super(message);
		this.name = 'OcrError';
	}
}

export type OcrWord = { text: string; confidence: number; left: number; top: number; width: number; height: number };
export type OcrLine = { text: string; confidence: number; words: OcrWord[] };
export type OcrResult = { lines: OcrLine[]; languages: OcrLanguage[]; durationMs: number };
export type OcrStatus = { available: boolean; version: string | null; languages: OcrLanguage[]; missingLanguages: OcrLanguage[] };

function positiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const OCR_LIMITS = {
	/** Largest accepted image, in bytes. */
	maxImageBytes: 8 * 1024 * 1024,
	/** Largest TSV output kept from Tesseract, in bytes. */
	maxOutputBytes: 4 * 1024 * 1024,
	timeoutMs: positiveInt(process.env.OCR_TIMEOUT_MS, 30_000),
	/** Tesseract processes at the same time. */
	concurrency: positiveInt(process.env.OCR_CONCURRENCY, 1),
	/** Requests allowed to wait for a free slot; more are refused with ocr_busy. */
	maxQueue: positiveInt(process.env.OCR_MAX_QUEUE, 4)
};

const binary = () => process.env.TESSERACT_BIN || 'tesseract';

/** Minimal environment: no proxies or credentials reach the child process. */
function childEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', OMP_THREAD_LIMIT: '1' };
	if (process.env.TESSDATA_PREFIX) env.TESSDATA_PREFIX = process.env.TESSDATA_PREFIX;
	return env;
}

/**
 * Languages to load: the receipt's country first, English for mixed labels.
 * Fewer languages make OCR faster; unknown country and app language load all four.
 */
export function ocrLanguagesFor(country: string | null | undefined, appLang?: string | null): OcrLanguage[] {
	const language = languageOfCountry(country ?? null) ?? appLang;
	if (language === 'pl') return ['pol', 'eng'];
	if (language === 'fr') return ['fra', 'eng'];
	if (language === 'de') return ['deu', 'eng'];
	// English receipts: English data plus the app language for names of imported goods.
	if (language === 'en' && country) return appLang && appLang !== 'en' ? ['eng', OCR_FOR_LANGUAGE[appLang] ?? 'fra'] : ['eng'];
	return [...OCR_LANGUAGES];
}

/** Tesseract data of each app / receipt language. */
export const OCR_FOR_LANGUAGE: Record<string, OcrLanguage> = { pl: 'pol', fr: 'fra', en: 'eng', de: 'deu' };

/**
 * Tesseract TSV words (level 5) as text lines in reading order. Lines are rebuilt
 * from the word boxes (top / height, corrected for the slant of the photo), so a
 * price column read as a separate block stays on the line of its item name.
 */
export function parseTesseractTsv(tsv: string): OcrLine[] {
	const words: Array<OcrWord & { group: string }> = [];
	const rows = tsv.split(/\r?\n/);
	const header = rows.shift()?.split('\t') ?? [];
	const column = (name: string) => header.indexOf(name);
	const at = { level: column('level'), block: column('block_num'), par: column('par_num'), line: column('line_num'),
		left: column('left'), top: column('top'), width: column('width'), height: column('height'), conf: column('conf'), text: column('text') };
	if (Object.values(at).some(index => index < 0)) return [];
	for (const row of rows) {
		const cells = row.split('\t');
		if (cells[at.level] !== '5') continue;
		const text = (cells[at.text] ?? '').trim();
		const confidence = Number(cells[at.conf]);
		if (!text || !Number.isFinite(confidence) || confidence < 0) continue;
		words.push({
			text, confidence, group: `${cells[at.block]}.${cells[at.par]}.${cells[at.line]}`,
			left: Number(cells[at.left]) || 0, top: Number(cells[at.top]) || 0,
			width: Number(cells[at.width]) || 0, height: Number(cells[at.height]) || 0
		});
	}
	return groupWordsIntoLines(words).map(line => ({
		text: line.text,
		confidence: line.confidence,
		words: line.words.map(({ group: _group, ...word }) => word)
	}));
}

/** Parser input from OCR lines: text, confidence, the median height of the words and the word boxes. */
export function receiptLinesOf(lines: OcrLine[]): Array<ReceiptTextLine & { confidence: number }> {
	return lines.map(line => {
		const heights = line.words.map(word => word.height).sort((a, b) => a - b);
		const height = heights.length ? heights[heights.length >> 1] : 0;
		return { text: line.text, confidence: line.confidence, ...(height ? { height } : {}), words: line.words };
	});
}

type RunResult = { code: number | null; stdout: string; stderr: string };

/** Runs Tesseract once; rejects with OcrError on a missing binary, timeout or oversized output. */
function runTesseract(args: string[], input: Uint8Array | null, timeoutMs: number): Promise<RunResult> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error: OcrError | null, result?: RunResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) reject(error); else resolve(result!);
		};
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(binary(), args, { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv(), shell: false });
		} catch {
			finish(new OcrError('ocr_unavailable'));
			return;
		}
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			finish(new OcrError('ocr_timeout'));
		}, timeoutMs);
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let outBytes = 0;
		child.stdout?.on('data', (chunk: Buffer) => {
			outBytes += chunk.length;
			if (outBytes > OCR_LIMITS.maxOutputBytes) {
				child.kill('SIGKILL');
				finish(new OcrError('ocr_failed', 'output too large'));
				return;
			}
			out.push(chunk);
		});
		child.stderr?.on('data', (chunk: Buffer) => { if (err.length < 64) err.push(chunk); });
		child.on('error', (error: NodeJS.ErrnoException) => finish(new OcrError(error.code === 'ENOENT' ? 'ocr_unavailable' : 'ocr_failed')));
		child.on('close', code => finish(null, { code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
		// A child that exits early closes stdin; that is reported through 'close'.
		child.stdin?.on('error', () => {});
		if (input) child.stdin?.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
		else child.stdin?.end();
	});
}

// Simple FIFO semaphore so a burst of uploads cannot start many Tesseract processes.
let running = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
	if (running >= OCR_LIMITS.concurrency) {
		if (waiting.length >= OCR_LIMITS.maxQueue) throw new OcrError('ocr_busy');
		await new Promise<void>(resolve => waiting.push(resolve));
	} else running++;
	try {
		return await task();
	} finally {
		const next = waiting.shift();
		if (next) next(); else running--;
	}
}

/** Characters a whitelist may hold: digits, letters and the signs of amounts. */
const WHITELIST = /^[0-9A-Za-z.,\-€]{1,64}$/u;

/**
 * Recognises text on one receipt photo (JPEG or PNG bytes). `whitelist` limits the
 * characters Tesseract may read (the second pass over the price column reads digits,
 * separators and signs only).
 */
export async function recognizeImage(image: Uint8Array, options: { languages?: OcrLanguage[]; psm?: number; whitelist?: string } = {}): Promise<OcrResult> {
	if (!image.byteLength || image.byteLength > OCR_LIMITS.maxImageBytes) throw new OcrError('ocr_failed', 'invalid image size');
	if (options.whitelist !== undefined && !WHITELIST.test(options.whitelist)) throw new OcrError('ocr_failed', 'invalid whitelist');
	if (options.psm !== undefined && ![3, 4, 6, 11].includes(options.psm)) throw new OcrError('ocr_failed', 'invalid page mode');
	const languages = (options.languages?.length ? options.languages : [...OCR_LANGUAGES]).filter(language => (OCR_LANGUAGES as readonly string[]).includes(language));
	if (!languages.length) throw new OcrError('ocr_failed', 'no language');
	// psm 4: a single column of text of variable sizes, which suits receipts.
	const psm = options.psm ?? 4;
	return withSlot(async () => {
		const started = Date.now();
		const whitelist = options.whitelist ? ['-c', `tessedit_char_whitelist=${options.whitelist}`] : [];
		const result = await runTesseract(['stdin', 'stdout', '-l', languages.join('+'), '--oem', '1', '--psm', String(psm), ...whitelist, 'tsv'], image, OCR_LIMITS.timeoutMs);
		if (result.code !== 0) throw new OcrError('ocr_failed', `exit ${result.code}`);
		return { lines: parseTesseractTsv(result.stdout), languages, durationMs: Date.now() - started };
	});
}

let cachedStatus: { at: number; value: OcrStatus } | null = null;
const STATUS_TTL_MS = 60_000;

/** Whether Tesseract and the four languages are installed (cached for a minute). */
export async function ocrStatus(now = Date.now()): Promise<OcrStatus> {
	if (cachedStatus && now - cachedStatus.at < STATUS_TTL_MS) return cachedStatus.value;
	let value: OcrStatus;
	try {
		const [version, list] = await Promise.all([
			runTesseract(['--version'], null, 5_000),
			runTesseract(['--list-langs'], null, 5_000)
		]);
		// Tesseract prints these to stdout or stderr depending on the version.
		const installed = new Set(`${list.stdout}\n${list.stderr}`.split(/\r?\n/).map(line => line.trim()));
		const languages = OCR_LANGUAGES.filter(language => installed.has(language));
		const versionLine = `${version.stdout}\n${version.stderr}`.split(/\r?\n/).find(line => /^tesseract\s/i.test(line.trim()))?.trim() ?? null;
		value = {
			available: version.code === 0 && languages.length === OCR_LANGUAGES.length,
			version: versionLine,
			languages,
			missingLanguages: OCR_LANGUAGES.filter(language => !installed.has(language))
		};
	} catch {
		value = { available: false, version: null, languages: [], missingLanguages: [...OCR_LANGUAGES] };
	}
	cachedStatus = { at: now, value };
	return value;
}

/** Test helper: forgets the cached status and queue state. */
export function resetOcrEngineForTests() {
	cachedStatus = null;
	running = 0;
	waiting.length = 0;
}
