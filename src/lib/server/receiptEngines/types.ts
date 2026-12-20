// The contract between the receipt scan and an extra reading engine (local model,
// Azure Document Intelligence, an OpenAI-compatible service). The built-in Tesseract
// reading always runs first; an engine only gives a second, better reading.
import type { ReceiptCountry, ReceiptCurrency, ReceiptLanguage } from '#lib/receipts/index';
import type { EngineId } from './settings';
import type { ReceiptExtraction } from './schema';

export type EngineImage = { bytes: Uint8Array; mime: 'image/jpeg' | 'image/png' };

/** What the built-in reading already knows; engines may use it to read better. */
export type EngineHints = { country: ReceiptCountry | null; language: ReceiptLanguage | null; currency: ReceiptCurrency | null };

export type EngineFailureCode = 'unavailable' | 'not_configured' | 'key_unreadable' | 'rate_limited' | 'refused' | 'timeout' | 'network' | 'invalid_answer'
	| 'busy' | 'overloaded' | 'parse_error' | 'oom' | 'failed';

/** Where a reading is: the model loads, reads the photo, writes the items, the answer is checked. */
export type EnginePhase = 'loading_model' | 'analyzing_image' | 'generating_items' | 'validating';
/** Progress of one reading; tokens and items are known only when the engine streams its answer. */
export type EngineProgress = { phase: EnginePhase; tokens: number | null; itemsSoFar: number | null };
export type ProgressReport = (progress: EngineProgress) => void;

/** An engine could not read the receipt. The code is shown to admins; it never carries a key. */
export class EngineFailure extends Error {
	constructor(readonly code: EngineFailureCode, readonly detail?: string) {
		super(`receipt engine: ${code}${detail ? ` (${detail})` : ''}`);
		this.name = 'EngineFailure';
	}
}

export interface ReceiptEngine {
	readonly id: Exclude<EngineId, 'tesseract'>;
	/** Whether the engine can take a receipt now (configured, key readable, model present). */
	available(): { ok: true } | { ok: false; reason: EngineFailureCode };
	/** Reads one receipt photo. Throws EngineFailure; the answer is checked by the caller. */
	extract(image: EngineImage, hints: EngineHints, signal: AbortSignal, progress?: ProgressReport): Promise<unknown>;
}

export type { ReceiptExtraction };
