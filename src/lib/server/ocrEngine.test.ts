import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { OCR_LIMITS, OcrError, ocrLanguagesFor, ocrStatus, parseTesseractTsv, recognizeImage, resetOcrEngineForTests } from './ocrEngine';

const HEADER = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
const word = (block: number, line: number, wordNum: number, left: number, top: number, conf: number, text: string) =>
	`5\t1\t${block}\t1\t${line}\t${wordNum}\t${left}\t${top}\t40\t20\t${conf}\t${text}`;
const TSV = [
	HEADER,
	'1\t1\t0\t0\t0\t0\t0\t0\t1000\t2000\t-1\t',
	word(1, 1, 1, 10, 10, 96, 'BIEDRONKA'),
	word(1, 2, 2, 300, 60, 90, '7,99A'),
	word(1, 2, 1, 10, 61, 80, 'MASLO'),
	word(1, 3, 1, 10, 110, -1, ''),
	word(2, 1, 1, 10, 160, 70, 'SUMA'),
	word(2, 1, 2, 300, 160, 88, '41,22')
].join('\n');

const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const ok = (stdout: string, stderr = ''): Behaviour => child => {
	child.stdout.end(stdout);
	child.stderr.end(stderr);
	child.emit('close', 0);
};

beforeEach(() => {
	calls.length = 0;
	behaviour = ok(TSV);
	resetOcrEngineForTests();
});
afterEach(() => vi.useRealTimers());

describe('parseTesseractTsv', () => {
	it('groups words into lines in reading order and skips empty or non-word rows', () => {
		const lines = parseTesseractTsv(TSV);
		expect(lines.map(line => line.text)).toEqual(['BIEDRONKA', 'MASLO 7,99A', 'SUMA 41,22']);
		expect(lines[1].confidence).toBe(85);
		expect(lines[1].words[0]).toMatchObject({ text: 'MASLO', left: 10, top: 61 });
	});

	it('returns nothing for output without the TSV header', () => {
		expect(parseTesseractTsv('BIEDRONKA\nSUMA 41,22')).toEqual([]);
	});
});

describe('ocrLanguagesFor', () => {
	it('loads the receipt country language with English, otherwise by app language or all four', () => {
		expect(ocrLanguagesFor('PL')).toEqual(['pol', 'eng']);
		expect(ocrLanguagesFor('FR', 'pl')).toEqual(['fra', 'eng']);
		expect(ocrLanguagesFor(null, 'de')).toEqual(['deu', 'eng']);
		expect(ocrLanguagesFor(null, 'en')).toEqual(['pol', 'fra', 'eng', 'deu']);
		expect(ocrLanguagesFor('DE', 'pl')).toEqual(['deu', 'eng']);
		expect(ocrLanguagesFor('BE')).toEqual(['fra', 'eng']);
		expect(ocrLanguagesFor('GB', 'pl')).toEqual(['eng', 'pol']);
		expect(ocrLanguagesFor('GB', 'en')).toEqual(['eng']);
		expect(ocrLanguagesFor('JP', 'fr')).toEqual(['fra', 'eng']);
	});
});

describe('recognizeImage', () => {
	it('sends the image on stdin and reads TSV from stdout, without a shell or inherited secrets', async () => {
		process.env.SECRET_FOR_TEST = 'x';
		const result = await recognizeImage(IMAGE, { languages: ['pol', 'eng'] });
		delete process.env.SECRET_FOR_TEST;
		expect(result.lines.map(line => line.text)).toEqual(['BIEDRONKA', 'MASLO 7,99A', 'SUMA 41,22']);
		expect(result.languages).toEqual(['pol', 'eng']);
		expect(calls).toHaveLength(1);
		expect(calls[0].command).toBe('tesseract');
		expect(calls[0].args).toEqual(['stdin', 'stdout', '-l', 'pol+eng', '--oem', '1', '--psm', '4', 'tsv']);
		expect(calls[0].options.shell).toBe(false);
		expect(calls[0].options.env).not.toHaveProperty('SECRET_FOR_TEST');
		expect(calls[0].options.env?.OMP_THREAD_LIMIT).toBe('1');
	});

	it('reads with a character whitelist and another page mode for the price column, and refuses odd values', async () => {
		await recognizeImage(IMAGE, { languages: ['eng'], psm: 6, whitelist: '0123456789,.-€' });
		expect(calls[0].args).toEqual(['stdin', 'stdout', '-l', 'eng', '--oem', '1', '--psm', '6', '-c', 'tessedit_char_whitelist=0123456789,.-€', 'tsv']);
		await expect(recognizeImage(IMAGE, { whitelist: 'a b' })).rejects.toMatchObject({ code: 'ocr_failed' });
		await expect(recognizeImage(IMAGE, { whitelist: '' })).rejects.toMatchObject({ code: 'ocr_failed' });
		await expect(recognizeImage(IMAGE, { psm: 13 })).rejects.toMatchObject({ code: 'ocr_failed' });
		expect(calls).toHaveLength(1);
	});

	it('passes the image bytes unchanged', async () => {
		let received: Buffer | null = null;
		behaviour = child => {
			const done = () => { received = Buffer.concat(child.input); ok(TSV)(child, []); };
			if (child.stdin.writableFinished) done(); else child.stdin.on('finish', done);
		};
		await recognizeImage(IMAGE);
		expect([...received!]).toEqual([...IMAGE]);
	});

	it('reports a missing binary as ocr_unavailable', async () => {
		behaviour = child => child.emit('error', Object.assign(new Error('spawn tesseract ENOENT'), { code: 'ENOENT' }));
		await expect(recognizeImage(IMAGE)).rejects.toMatchObject({ code: 'ocr_unavailable' });
	});

	it('reports a non-zero exit as ocr_failed', async () => {
		behaviour = child => { child.stderr.end('Error in pixReadMem'); child.emit('close', 1); };
		await expect(recognizeImage(IMAGE)).rejects.toMatchObject({ code: 'ocr_failed' });
	});

	it('kills Tesseract after the timeout', async () => {
		const original = OCR_LIMITS.timeoutMs;
		OCR_LIMITS.timeoutMs = 20;
		let child: FakeChild | null = null;
		behaviour = spawned => { child = spawned; };
		try {
			await expect(recognizeImage(IMAGE)).rejects.toMatchObject({ code: 'ocr_timeout' });
			expect(child!.kill).toHaveBeenCalledWith('SIGKILL');
		} finally {
			OCR_LIMITS.timeoutMs = original;
		}
	});

	it('refuses empty or oversized images without starting Tesseract', async () => {
		await expect(recognizeImage(new Uint8Array())).rejects.toBeInstanceOf(OcrError);
		await expect(recognizeImage(new Uint8Array(OCR_LIMITS.maxImageBytes + 1))).rejects.toMatchObject({ code: 'ocr_failed' });
		expect(calls).toHaveLength(0);
	});

	it('runs one process at a time, queues the next ones and refuses a full queue', async () => {
		const pending: FakeChild[] = [];
		behaviour = child => { pending.push(child); };
		const first = recognizeImage(IMAGE);
		const queued = Array.from({ length: OCR_LIMITS.maxQueue }, () => recognizeImage(IMAGE));
		await expect(recognizeImage(IMAGE)).rejects.toMatchObject({ code: 'ocr_busy' });
		await new Promise(resolve => setImmediate(resolve));
		expect(calls).toHaveLength(1);
		ok(TSV)(pending.shift()!, []);
		await first;
		for (const job of queued) {
			await new Promise(resolve => setImmediate(resolve));
			expect(pending).toHaveLength(1);
			ok(TSV)(pending.shift()!, []);
			await job;
		}
		expect(calls).toHaveLength(1 + OCR_LIMITS.maxQueue);
	});
});

describe('ocrStatus', () => {
	const statusBehaviour = (langs: string): Behaviour => (child, args) => {
		if (args[0] === '--version') ok('tesseract 5.5.2\n leptonica-1.85.0\n')(child, args);
		else ok('', `List of available languages in "/usr/share/tessdata/" (${langs.split('\n').length}):\n${langs}\n`)(child, args);
	};

	it('is available when all four languages are installed', async () => {
		behaviour = statusBehaviour('deu\neng\nfra\nosd\npol');
		expect(await ocrStatus(1)).toEqual({ available: true, version: 'tesseract 5.5.2', languages: ['pol', 'fra', 'eng', 'deu'], missingLanguages: [] });
	});

	it('names missing languages and is then unavailable', async () => {
		behaviour = statusBehaviour('eng\npol');
		expect(await ocrStatus(1)).toMatchObject({ available: false, languages: ['pol', 'eng'], missingLanguages: ['fra', 'deu'] });
	});

	it('is unavailable without the binary and caches the answer for a minute', async () => {
		behaviour = child => child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
		expect(await ocrStatus(1000)).toEqual({ available: false, version: null, languages: [], missingLanguages: ['pol', 'fra', 'eng', 'deu'] });
		const spawned = calls.length;
		await ocrStatus(30_000);
		expect(calls).toHaveLength(spawned);
		await ocrStatus(70_000);
		expect(calls.length).toBeGreaterThan(spawned);
	});
});
