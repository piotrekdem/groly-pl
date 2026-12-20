import { describe, expect, it } from 'vitest';
import { batchReport, duplicateOf, reviewReason, runBatch, type BatchScan, type BatchSave } from './batchImport';
import { emptyLine, type EditableReceipt, type StoredReceipt } from './scanDraft';

function draft(overrides: Partial<EditableReceipt> & { items?: [string, string][] } = {}): EditableReceipt {
	const { items = [['MLEKO 1L', '3,49'], ['CHLEB', '4,99']], ...rest } = overrides;
	return {
		storeName: 'Biedronka', date: '2026-12-18', time: '19:22', receiptNumber: '4521', detectedCurrency: 'PLN', currency: 'PLN', source: 'ocr', total: 8.48,
		lines: items.map(([name, price]) => ({ ...emptyLine(), name, unitPrice: price })),
		...rest
	};
}

const stored = (overrides: Partial<StoredReceipt> = {}): StoredReceipt => ({
	id: 'saved-1', storeName: 'BIEDRONKA', purchasedAt: new Date('2026-12-18T08:00').getTime(), total: 1, currency: 'PLN', receiptNumber: '004521', ...overrides
});

type FakeFile = { name: string; result: BatchScan };

function harness(files: FakeFile[], existing: StoredReceipt[] = [], saveResult?: (n: number) => BatchSave) {
	let running = 0;
	let maxRunning = 0;
	const order: string[] = [];
	const saved: { storeName: string | null; receiptNumber: string | null }[] = [];
	const updates: string[][] = [];
	const run = () => runBatch(files, {
		fileName: file => file.name,
		stored: existing,
		scan: async file => {
			running++;
			maxRunning = Math.max(maxRunning, running);
			order.push(file.name);
			await new Promise(resolve => setTimeout(resolve, 2));
			running--;
			return file.result;
		},
		save: async payload => {
			saved.push({ storeName: payload.storeName, receiptNumber: payload.receiptNumber });
			return saveResult?.(saved.length) ?? { ok: true, receiptId: `r${saved.length}`, itemCount: payload.items.length, duplicate: false };
		},
		onUpdate: entries => updates.push(entries.map(entry => entry.status))
	});
	return { run, order, saved, updates, maxRunning: () => maxRunning };
}

describe('duplicates in a multi-file import (the same 5-field rule as one scan)', () => {
	it('matches the number without separators or leading zeros, with the store and the day', () => {
		expect(duplicateOf(draft(), [stored()])?.id).toBe('saved-1');
		expect(duplicateOf(draft({ receiptNumber: '45-21' }), [stored()])?.id).toBe('saved-1');
	});

	it('matches the same number in the same store on another day, never another store or another number', () => {
		expect(duplicateOf(draft(), [stored({ purchasedAt: new Date('2026-12-17T19:22').getTime() })])?.id).toBe('saved-1');
		expect(duplicateOf(draft(), [stored({ storeName: 'Lidl' })])).toBeNull();
		// Another number: never a duplicate, even with the same day, time, count and total.
		expect(duplicateOf(draft(), [stored({ receiptNumber: '4522', total: 8.48, purchasedAt: new Date('2026-12-18T19:22').getTime(), itemCount: 2 })])).toBeNull();
	});

	it('without numbers matches 3 of date, time, lines or pieces and total, as the single scan does', () => {
		const noNumber = draft({ receiptNumber: '' });
		const at = new Date('2026-12-18T19:24').getTime();
		expect(duplicateOf(noNumber, [stored({ receiptNumber: null, purchasedAt: at, total: 8.48 })])?.id).toBe('saved-1');
		expect(duplicateOf(noNumber, [stored({ receiptNumber: null, purchasedAt: new Date('2026-12-18T10:00').getTime(), total: 8.48 })])).toBeNull();
		expect(duplicateOf(noNumber, [stored({ receiptNumber: null, purchasedAt: new Date('2026-12-18T10:00').getTime(), total: 8.48, itemCount: 2 })])?.id).toBe('saved-1');
	});

	it('checks later files against the ones saved earlier in the same batch, by lines and pieces too', async () => {
		const files: FakeFile[] = [
			{ name: 'a.jpg', result: { ok: true, receipt: draft({ receiptNumber: '' }) } },
			{ name: 'b.jpg', result: { ok: true, receipt: draft({ receiptNumber: '', time: '19:23', total: null }) } }
		];
		const { run, saved } = harness(files);
		const entries = await run();
		expect(entries.map(entry => entry.status)).toEqual(['imported', 'duplicate']);
		expect(saved).toHaveLength(1);
	});
});

describe('what waits for review', () => {
	it('saves only complete drafts whose items add up to the printed total', () => {
		expect(reviewReason(draft())).toBeNull();
		expect(reviewReason(draft({ items: [] }))).toBe('lines');
		expect(reviewReason(draft({ items: [['', '3,49']] , total: 3.49 }))).toBe('lines');
		expect(reviewReason(draft({ total: 9.99 }))).toBe('total');
		const unsure = draft();
		unsure.lines[0].lowConfidence = true;
		expect(reviewReason(unsure)).toBe('low_confidence');
	});
});

describe('importing several files', () => {
	it('reads the files one at a time in the chosen order and reports every outcome', async () => {
		const files: FakeFile[] = [
			{ name: 'a.jpg', result: { ok: true, receipt: draft({ receiptNumber: '1001' }) } },
			{ name: 'b.pdf', result: { ok: true, receipt: draft() } },
			{ name: 'c.eml', result: { ok: false, error: 'Nie znaleziono paragonu w wiadomości.' } },
			{ name: 'd.html', result: { ok: true, receipt: draft({ receiptNumber: '1002', total: 20 }) } },
			{ name: 'e.png', result: { ok: true, receipt: draft({ receiptNumber: '1001' }) } }
		];
		const test = harness(files, [stored()]);
		const entries = await test.run();
		expect(test.maxRunning()).toBe(1);
		expect(test.order).toEqual(['a.jpg', 'b.pdf', 'c.eml', 'd.html', 'e.png']);
		expect(entries.map(entry => [entry.name, entry.status])).toEqual([
			['a.jpg', 'imported'], ['b.pdf', 'duplicate'], ['c.eml', 'failed'], ['d.html', 'review'], ['e.png', 'duplicate']
		]);
		expect(entries[1].receiptId).toBe('saved-1');
		expect(entries[4].receiptId).toBe('r1');
		expect(entries[2].error).toBe('Nie znaleziono paragonu w wiadomości.');
		expect(entries[3]).toMatchObject({ review: 'total' });
		expect(entries[3].draft?.receiptNumber).toBe('1002');
		expect(test.saved).toEqual([{ storeName: 'Biedronka', receiptNumber: '1001' }]);
		expect(batchReport(entries)).toEqual({ imported: 1, duplicates: 2, review: 1, failed: 1, items: 2 });
		expect(test.updates[0]).toEqual(['waiting', 'waiting', 'waiting', 'waiting', 'waiting']);
		expect(test.updates.some(statuses => statuses[0] === 'reading' && statuses[1] === 'waiting')).toBe(true);
	});

	it('counts a draft waiting for review when the same receipt comes again in the batch', async () => {
		const twice = draft({ receiptNumber: '7', total: 1 });
		const entries = await harness([{ name: 'x', result: { ok: true, receipt: twice } }, { name: 'y', result: { ok: true, receipt: { ...twice } } }]).run();
		expect(entries.map(entry => entry.status)).toEqual(['review', 'duplicate']);
	});

	it('reports a save error and a server-side duplicate, and keeps the draft of the failed save', async () => {
		const entries = await harness(
			[{ name: 'x', result: { ok: true, receipt: draft({ receiptNumber: '1' }) } }, { name: 'y', result: { ok: true, receipt: draft({ receiptNumber: '2' }) } }],
			[],
			n => n === 1 ? { ok: false, error: 'offline' } : { ok: true, receiptId: 'old', itemCount: 2, duplicate: true }
		).run();
		expect(entries.map(entry => entry.status)).toEqual(['failed', 'duplicate']);
		expect(entries[0].draft?.receiptNumber).toBe('1');
		expect(entries[1].receiptId).toBe('old');
	});

	it('stops before the next file when asked, leaving the rest unread', async () => {
		let stop = false;
		const order: string[] = [];
		const entries = await runBatch(['a', 'b', 'c'], {
			fileName: name => name, stored: [], cancelled: () => stop,
			scan: async name => { order.push(name); stop = true; return { ok: false, error: 'x' }; },
			save: async () => ({ ok: false, error: '' })
		});
		expect(order).toEqual(['a']);
		expect(entries.map(entry => entry.status)).toEqual(['failed', 'waiting', 'waiting']);
	});

	it('turns a thrown scan into an error entry and goes on', async () => {
		const entries = await runBatch(['a', 'b'], {
			fileName: name => name, stored: [],
			scan: async name => { if (name === 'a') throw new Error('network'); return { ok: true, receipt: draft() }; },
			save: async () => ({ ok: true, receiptId: 'r', itemCount: 2, duplicate: false })
		});
		expect(entries.map(entry => entry.status)).toEqual(['failed', 'imported']);
	});
});
