import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeChild = EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough; kill: ReturnType<typeof vi.fn>; input: Buffer[] };
type Behaviour = (child: FakeChild, args: string[]) => void;

const calls: Array<{ command: string; args: string[]; options: { env?: NodeJS.ProcessEnv; shell?: boolean } }> = [];
let behaviour: Behaviour = () => {};

vi.mock('node:child_process', () => ({
	spawn: (command: string, args: string[], options: { env?: NodeJS.ProcessEnv; shell?: boolean }) => {
		calls.push({ command, args, options });
		const child = new EventEmitter() as FakeChild;
		child.stdin = new PassThrough();
		child.stdout = new PassThrough();
		child.stderr = new PassThrough();
		child.input = [];
		child.stdin.on('data', chunk => child.input.push(chunk));
		child.kill = vi.fn(() => { setImmediate(() => child.emit('close', null)); return true; });
		setImmediate(() => behaviour(child, args));
		return child;
	}
}));

import { PDF_LIMITS, extractPdfText, isPdf, pdfTextAvailable, pdfTextLines, resetPdfTextForTests } from './pdfText';

const FIXTURES = new URL('../receipts/fixtures/', import.meta.url);
const LECLERC_TEXT = readFileSync(new URL('leclerc-e-ticket.txt', FIXTURES), 'utf8');
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const ok = (stdout: string): Behaviour => child => {
	child.stdout.end(stdout);
	child.stderr.end('');
	child.emit('close', 0);
};

beforeEach(() => {
	calls.length = 0;
	behaviour = ok(LECLERC_TEXT);
	resetPdfTextForTests();
});

describe('isPdf', () => {
	it('accepts the %PDF- signature at the start or within the first kilobyte', () => {
		expect(isPdf(PDF)).toBe(true);
		expect(isPdf(new Uint8Array([0xef, 0xbb, 0xbf, ...PDF]))).toBe(true);
		const late = new Uint8Array(1100);
		late.set(PDF, 1050);
		expect(isPdf(late)).toBe(false);
	});

	it('refuses images, text and a bare "%PDF" without the dash', () => {
		expect(isPdf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
		expect(isPdf(new TextEncoder().encode('%PDF'))).toBe(false);
		expect(isPdf(new TextEncoder().encode('hello'))).toBe(false);
		expect(isPdf(new Uint8Array())).toBe(false);
	});
});

describe('pdfTextLines', () => {
	it('splits pages on form feeds, drops empty lines and trailing spaces', () => {
		expect(pdfTextLines('A  \n\nB\fC\r\n\f')).toEqual(['A', 'B', 'C']);
	});
});

describe('extractPdfText', () => {
	it('pipes the PDF to pdftotext -layout on stdin and reads UTF-8 text from stdout, without a shell or the server environment', async () => {
		process.env.SECRET_FOR_TEST = 'x';
		try {
			const result = await extractPdfText(PDF);
			expect(calls).toHaveLength(1);
			expect(calls[0].command).toBe('pdftotext');
			expect(calls[0].args).toEqual(['-layout', '-enc', 'UTF-8', '-eol', 'unix', '-q', '-', '-']);
			expect(calls[0].options.shell).toBe(false);
			expect(Object.keys(calls[0].options.env ?? {})).toEqual(['PATH']);
			expect(result.pages).toBe(2);
			expect(result.lines[0]).toBe('E.Leclerc');
			expect(result.lines).toContain('>> FRUITS ET LEGUMES');
			expect(result.lines.some(line => line.startsWith('Reste à payer'))).toBe(true);
		} finally {
			delete process.env.SECRET_FOR_TEST;
		}
	});

	it('reports a PDF without a text layer as pdf_no_text', async () => {
		behaviour = ok('\f');
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_no_text' });
		behaviour = ok('  \n \f \n\f');
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_no_text' });
	});

	it('maps a failing, missing or slow pdftotext to stable codes', async () => {
		behaviour = child => { child.stdout.end(''); child.stderr.end('Syntax Error'); child.emit('close', 1); };
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_failed' });
		behaviour = child => child.emit('error', Object.assign(new Error('spawn pdftotext ENOENT'), { code: 'ENOENT' }));
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_unavailable' });
		const original = PDF_LIMITS.timeoutMs;
		PDF_LIMITS.timeoutMs = 20;
		behaviour = () => {};
		try {
			await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_failed', message: 'timeout' });
		} finally {
			PDF_LIMITS.timeoutMs = original;
		}
	});

	it('stops reading output past the limit', async () => {
		behaviour = child => child.stdout.write(Buffer.alloc(PDF_LIMITS.maxOutputBytes + 1, 0x41));
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_failed', message: 'output too large' });
	});

	it('refuses an empty or oversized file before starting pdftotext', async () => {
		await expect(extractPdfText(new Uint8Array())).rejects.toMatchObject({ code: 'pdf_failed' });
		await expect(extractPdfText(new Uint8Array(PDF_LIMITS.maxPdfBytes + 1))).rejects.toMatchObject({ code: 'pdf_failed' });
		expect(calls).toHaveLength(0);
	});

	it('refuses with pdf_busy once the queue is full', async () => {
		const pending: FakeChild[] = [];
		behaviour = child => pending.push(child);
		const jobs = Array.from({ length: PDF_LIMITS.concurrency + PDF_LIMITS.maxQueue }, () => extractPdfText(PDF));
		await expect(extractPdfText(PDF)).rejects.toMatchObject({ code: 'pdf_busy' });
		behaviour = ok(LECLERC_TEXT);
		for (const child of pending.splice(0)) ok(LECLERC_TEXT)(child, []);
		await Promise.all(jobs);
	});
});

describe('pdfTextAvailable', () => {
	it('is true when pdftotext -v exits with 0 and caches the answer for a minute', async () => {
		behaviour = child => { child.stderr.end('pdftotext version 25.12.0'); child.stdout.end(''); child.emit('close', 0); };
		expect(await pdfTextAvailable(1)).toBe(true);
		expect(calls[0].args).toEqual(['-v']);
		behaviour = child => child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
		expect(await pdfTextAvailable(30_000)).toBe(true);
		expect(await pdfTextAvailable(70_000)).toBe(false);
	});
});
