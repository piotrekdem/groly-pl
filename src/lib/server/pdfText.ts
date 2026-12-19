// Local text extraction for e-receipts sent as PDF. Runs `pdftotext` from
// poppler-utils installed in the container (see Dockerfile): the PDF goes in on
// stdin, plain text comes back on stdout. Nothing is written to disk, no network
// is used, and the file is not kept or logged after the call. Only the text
// layer is read; a PDF that is just a scanned picture has none (pdf_no_text).
import { spawn } from 'node:child_process';

export type PdfErrorCode = 'pdf_unavailable' | 'pdf_failed' | 'pdf_no_text' | 'pdf_busy';

export class PdfTextError extends Error {
	constructor(public code: PdfErrorCode, message: string = code) {
		super(message);
		this.name = 'PdfTextError';
	}
}

function positiveInt(value: string | undefined, fallback: number): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const PDF_LIMITS = {
	/** Largest accepted PDF, in bytes. */
	maxPdfBytes: 8 * 1024 * 1024,
	/** Largest text output kept from pdftotext, in bytes. */
	maxOutputBytes: 4 * 1024 * 1024,
	timeoutMs: positiveInt(process.env.PDF_TIMEOUT_MS, 20_000),
	/** pdftotext processes at the same time. */
	concurrency: positiveInt(process.env.PDF_CONCURRENCY, 2),
	/** Requests allowed to wait for a free slot; more are refused with pdf_busy. */
	maxQueue: positiveInt(process.env.PDF_MAX_QUEUE, 4)
};

const binary = () => process.env.PDFTOTEXT_BIN || 'pdftotext';

/** Minimal environment: no proxies or credentials reach the child process. */
function childEnv(): NodeJS.ProcessEnv {
	return { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' };
}

/** `%PDF-` within the first kilobyte, as readers accept a little leading junk. */
export function isPdf(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, 1024) - 5;
	for (let index = 0; index <= limit; index++) {
		if (bytes[index] === 0x25 && bytes[index + 1] === 0x50 && bytes[index + 2] === 0x44 && bytes[index + 3] === 0x46 && bytes[index + 4] === 0x2d) return true;
	}
	return false;
}

type RunResult = { code: number | null; stdout: string };

function runPdftotext(args: string[], input: Uint8Array | null, timeoutMs: number): Promise<RunResult> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (error: PdfTextError | null, result?: RunResult) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) reject(error); else resolve(result!);
		};
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(binary(), args, { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv(), shell: false });
		} catch {
			finish(new PdfTextError('pdf_unavailable'));
			return;
		}
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			finish(new PdfTextError('pdf_failed', 'timeout'));
		}, timeoutMs);
		const out: Buffer[] = [];
		let outBytes = 0;
		child.stdout?.on('data', (chunk: Buffer) => {
			outBytes += chunk.length;
			if (outBytes > PDF_LIMITS.maxOutputBytes) {
				child.kill('SIGKILL');
				finish(new PdfTextError('pdf_failed', 'output too large'));
				return;
			}
			out.push(chunk);
		});
		// Error text may quote the document; it is drained and dropped.
		child.stderr?.on('data', () => {});
		child.on('error', (error: NodeJS.ErrnoException) => finish(new PdfTextError(error.code === 'ENOENT' ? 'pdf_unavailable' : 'pdf_failed')));
		child.on('close', code => finish(null, { code, stdout: Buffer.concat(out).toString('utf8') }));
		child.stdin?.on('error', () => {});
		if (input) child.stdin?.end(Buffer.from(input.buffer, input.byteOffset, input.byteLength));
		else child.stdin?.end();
	});
}

let running = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
	if (running >= PDF_LIMITS.concurrency) {
		if (waiting.length >= PDF_LIMITS.maxQueue) throw new PdfTextError('pdf_busy');
		await new Promise<void>(resolve => waiting.push(resolve));
	} else running++;
	try {
		return await task();
	} finally {
		const next = waiting.shift();
		if (next) next(); else running--;
	}
}

/** Splits pdftotext output into non-empty lines; pages are separated by form feeds. */
export function pdfTextLines(text: string): string[] {
	return text.split(/\f|\r?\n/u).map(line => line.replace(/\s+$/u, '')).filter(line => line.trim() !== '');
}

export type PdfTextResult = { lines: string[]; pages: number; durationMs: number };

/** Reads the text layer of a PDF e-receipt, keeping the column layout. */
export async function extractPdfText(pdf: Uint8Array): Promise<PdfTextResult> {
	if (!pdf.byteLength || pdf.byteLength > PDF_LIMITS.maxPdfBytes) throw new PdfTextError('pdf_failed', 'invalid size');
	return withSlot(async () => {
		const started = Date.now();
		const result = await runPdftotext(['-layout', '-enc', 'UTF-8', '-eol', 'unix', '-q', '-', '-'], pdf, PDF_LIMITS.timeoutMs);
		// Non-zero exit: damaged or encrypted file.
		if (result.code !== 0) throw new PdfTextError('pdf_failed', `exit ${result.code}`);
		const lines = pdfTextLines(result.stdout);
		if (!lines.length) throw new PdfTextError('pdf_no_text');
		const pages = result.stdout.replace(/\f\s*$/u, '').split('\f').length;
		return { lines, pages, durationMs: Date.now() - started };
	});
}

let cachedStatus: { at: number; value: boolean } | null = null;
const STATUS_TTL_MS = 60_000;

/** Whether pdftotext is installed (cached for a minute). */
export async function pdfTextAvailable(now = Date.now()): Promise<boolean> {
	if (cachedStatus && now - cachedStatus.at < STATUS_TTL_MS) return cachedStatus.value;
	let value = false;
	try {
		const result = await runPdftotext(['-v'], null, 5_000);
		value = result.code === 0;
	} catch {
		value = false;
	}
	cachedStatus = { at: now, value };
	return value;
}

/** Test helper: forgets the cached status and queue state. */
export function resetPdfTextForTests() {
	cachedStatus = null;
	running = 0;
	waiting.length = 0;
}
