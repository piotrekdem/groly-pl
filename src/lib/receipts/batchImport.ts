// Importing several receipt files at once (photos, PDF e-receipts, .eml, .html).
// Files are read strictly one after another, so the local OCR on the app server
// never gets more than one picture from this device at a time. A receipt is saved
// at once only when its draft is complete and consistent; anything doubtful is
// kept as a draft for the person to check in the normal preview.

import { countDiffers, editableCount, editableTotal, parseDecimal, savePayload, similarReceipts, totalDiffers, newClientRequestId, type EditableReceipt, type StoredReceipt } from './scanDraft';

/** More files than this in one go are refused before anything is read. */
export const MAX_BATCH_FILES = 20;

export type BatchStatus = 'waiting' | 'reading' | 'imported' | 'duplicate' | 'review' | 'failed';
export type BatchReviewReason = 'lines' | 'total' | 'count' | 'low_confidence';

export type BatchEntry = {
	key: string;
	name: string;
	status: BatchStatus;
	/** Translated error text for 'failed'. */
	error?: string;
	/** Why a draft waits for review instead of being saved. */
	review?: BatchReviewReason;
	/** Draft kept for review, or the duplicate that was skipped. */
	draft?: EditableReceipt;
	/** The saved receipt (imported) or the saved receipt it repeats (duplicate). */
	receiptId?: string;
	itemCount?: number;
};

export type BatchScan = { ok: true; receipt: EditableReceipt } | { ok: false; error: string };
export type BatchSave = { ok: true; receiptId: string; itemCount: number; duplicate: boolean } | { ok: false; error: string };

export type BatchReport = { imported: number; duplicates: number; review: number; failed: number; items: number };

export type BatchDeps<F> = {
	scan: (file: F) => Promise<BatchScan>;
	save: (payload: NonNullable<ReturnType<typeof savePayload>>) => Promise<BatchSave>;
	/** Receipts already saved by this user (to recognise duplicates). */
	stored: StoredReceipt[];
	/** Called after every change, with a fresh copy of the queue. */
	onUpdate?: (entries: BatchEntry[]) => void;
	/** Stops the queue before the next file when it returns true. */
	cancelled?: () => boolean;
	fileName: (file: F) => string;
};

/**
 * A receipt the user already has, by the same rule as the warning of a single scan
 * (`similarReceipts`): in the same store, the same receipt number, or 3 of date,
 * time, lines or pieces and total. Two different receipt numbers never repeat.
 */
export function duplicateOf(receipt: EditableReceipt, stored: StoredReceipt[]): StoredReceipt | null {
	return similarReceipts(receipt, stored)[0] ?? null;
}

/** Why a draft should be looked at before it is saved, or null when it can be saved as read. */
export function reviewReason(receipt: EditableReceipt): BatchReviewReason | null {
	if (!receipt.lines.length || !savePayload(receipt, 'check')) return 'lines';
	if (receipt.total !== null && totalDiffers(receipt)) return 'total';
	if (countDiffers(receipt)) return 'count';
	if (receipt.lines.some(line => line.lowConfidence)) return 'low_confidence';
	return null;
}

/** Stored-receipt shape of a draft, so later files in the batch are checked against it. */
function asStored(receipt: EditableReceipt, receiptId: string): StoredReceipt {
	const purchasedAt = new Date(`${receipt.date}T${receipt.time || '12:00'}`).getTime();
	return {
		id: receiptId, storeName: receipt.storeName || null, purchasedAt, total: receipt.total ?? editableTotal(receipt), currency: receipt.currency, receiptNumber: receipt.receiptNumber || null,
		itemCount: editableCount(receipt).lines,
		items: receipt.lines.map(line => ({ quantity: parseDecimal(line.quantity) ?? 1, unit: line.unit }))
	};
}

export function batchReport(entries: BatchEntry[]): BatchReport {
	const count = (status: BatchStatus) => entries.filter(entry => entry.status === status).length;
	return {
		imported: count('imported'), duplicates: count('duplicate'), review: count('review'), failed: count('failed'),
		items: entries.reduce((sum, entry) => sum + (entry.status === 'imported' ? entry.itemCount ?? 0 : 0), 0)
	};
}

let batchCounter = 0;

/** Reads and saves the files one by one; resolves with the final queue. */
export async function runBatch<F>(files: F[], deps: BatchDeps<F>): Promise<BatchEntry[]> {
	const entries: BatchEntry[] = files.map(file => ({ key: `batch-${Date.now().toString(36)}-${(batchCounter++).toString(36)}`, name: deps.fileName(file), status: 'waiting' }));
	const known = [...deps.stored];
	const update = () => deps.onUpdate?.(entries.map(entry => ({ ...entry })));
	update();
	for (const [index, file] of files.entries()) {
		if (deps.cancelled?.()) break;
		const entry = entries[index];
		entry.status = 'reading';
		update();
		let scanned: BatchScan;
		try { scanned = await deps.scan(file); } catch { scanned = { ok: false, error: '' }; }
		if (!scanned.ok) {
			Object.assign(entry, { status: 'failed', error: scanned.error });
			update();
			continue;
		}
		const receipt = scanned.receipt;
		const repeated = duplicateOf(receipt, known);
		if (repeated) {
			Object.assign(entry, { status: 'duplicate', draft: receipt, receiptId: repeated.id });
			update();
			continue;
		}
		const review = reviewReason(receipt);
		if (review) {
			Object.assign(entry, { status: 'review', review, draft: receipt });
			// A receipt waiting for review still counts as known: the same file twice
			// in one batch is reported as a duplicate, not offered twice.
			known.push(asStored(receipt, entry.key));
			update();
			continue;
		}
		let saved: BatchSave;
		try { saved = await deps.save(savePayload(receipt, newClientRequestId())!); } catch { saved = { ok: false, error: '' }; }
		if (!saved.ok) Object.assign(entry, { status: 'failed', error: saved.error, draft: receipt });
		else if (saved.duplicate) Object.assign(entry, { status: 'duplicate', receiptId: saved.receiptId });
		else {
			Object.assign(entry, { status: 'imported', receiptId: saved.receiptId, itemCount: saved.itemCount });
			known.push(asStored(receipt, saved.receiptId));
		}
		update();
	}
	return entries.map(entry => ({ ...entry }));
}
