// Which engine reads a receipt after the built-in reading, and how its answer
// becomes a draft. The built-in reading is always there first: every failure, limit
// or missing setting leaves the user with it, never with an error.
import type { ParsedReceipt, ReceiptTextLine } from '#lib/receipts/index';
import type { SecretBox } from '#lib/server/secretBox';
import { preferEngine, readingComplete, reconcileExtraction } from './reconcile';
import { validateExtraction } from './schema';
import { externalService, userReceiptsLocalOnly } from './externalService';
import { SENDING_ENGINES, recordUsage, withinLimits, type EngineId, type EngineSettingsRow } from './settings';
import { EngineFailure, type EngineFailureCode, type EngineHints, type EngineImage, type ReceiptEngine } from './types';

type Tx = any;
export type ExtraEngineId = Exclude<EngineId, 'tesseract'>;
export type EngineFactory = (row: EngineSettingsRow, box: SecretBox | null) => ReceiptEngine;

/** The longest one engine reading may take, all its requests together. */
export const ENGINE_READ_TIMEOUT_MS = 180_000;

const factories = new Map<ExtraEngineId, EngineFactory>();

/** Adapters register here (OpenAI-compatible, Azure, local model). */
export function registerEngine(id: ExtraEngineId, factory: EngineFactory | null): void {
	if (factory) factories.set(id, factory);
	else factories.delete(id);
}

/** The adapter of an engine, if one is registered. */
export function engineFactory(id: ExtraEngineId): EngineFactory | null {
	return factories.get(id) ?? null;
}

export type SkipReason = 'built_in' | 'not_needed' | 'consent_missing' | 'local_only' | 'monthly_limit' | 'daily_limit' | EngineFailureCode;
export type EnginePlan = { run: true; engine: ReceiptEngine } | { run: false; reason: SkipReason };

/**
 * Whether an extra engine reads this receipt: the admin chose one, it may send
 * photos (consent), the user did not ask to keep receipts local when the engine
 * is an external service, it is needed ("only when needed": the built-in reading
 * does not add up), it is configured, and the monthly and daily limits allow it.
 */
export function planEngine(tx: Tx, userId: string, row: EngineSettingsRow, box: SecretBox | null, ocr: ParsedReceipt, now = Date.now()): EnginePlan {
	if (row.engine === 'tesseract') return { run: false, reason: 'built_in' };
	if ((SENDING_ENGINES as readonly string[]).includes(row.engine) && !row.consentAt) return { run: false, reason: 'consent_missing' };
	if (externalService(row) && userReceiptsLocalOnly(tx, userId)) return { run: false, reason: 'local_only' };
	if (row.mode === 'when_needed' && readingComplete(ocr)) return { run: false, reason: 'not_needed' };
	const factory = factories.get(row.engine);
	if (!factory) return { run: false, reason: 'unavailable' };
	const engine = factory(row, box);
	const ready = engine.available();
	if (!ready.ok) return { run: false, reason: ready.reason };
	const limits = withinLimits(tx, row, row.engine, userId, now);
	if (!limits.ok) return { run: false, reason: limits.reason };
	return { run: true, engine };
}

export type EngineReading = { ok: true; draft: ParsedReceipt; better: boolean } | { ok: false; reason: EngineFailureCode };

/**
 * One engine reading, checked and reconciled with the OCR. Usage is counted:
 * a success, a failure (the engine erred or answered nonsense), or a fallback (it
 * answered, but the built-in reading adds up and the engine's does not).
 */
export async function readWithEngine(tx: Tx, userId: string, engine: ReceiptEngine, image: EngineImage, hints: EngineHints,
	ocr: ParsedReceipt, lines: ReceiptTextLine[], signal: AbortSignal): Promise<EngineReading> {
	const limited = AbortSignal.any([signal, AbortSignal.timeout(ENGINE_READ_TIMEOUT_MS)]);
	try {
		const answer = await engine.extract(image, hints, limited);
		const extraction = validateExtraction(answer);
		if (!extraction || !extraction.items.length) throw new EngineFailure('invalid_answer');
		const draft = reconcileExtraction(extraction, ocr, lines);
		const better = preferEngine(ocr, draft);
		recordUsage(tx, engine.id, userId, better ? 'success' : 'fallback');
		return { ok: true, draft, better };
	} catch (failure) {
		recordUsage(tx, engine.id, userId, 'failure');
		if (failure instanceof EngineFailure) return { ok: false, reason: failure.code };
		return { ok: false, reason: limited.aborted ? 'timeout' : 'failed' };
	}
}

/** JPEG or PNG, by the first bytes (the scan route already refused anything else). */
export function imageOf(bytes: Uint8Array): EngineImage {
	const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
	return { bytes, mime: png ? 'image/png' : 'image/jpeg' };
}
