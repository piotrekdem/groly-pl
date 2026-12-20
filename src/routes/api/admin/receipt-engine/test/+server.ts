import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { secretBox } from '#lib/server/secretBox';
import { audit, readEngineSettings, recordUsage } from '#lib/server/receiptEngines/settings';
import { engineFactory, type ExtraEngineId } from '#lib/server/receiptEngines/orchestrator';
import { validateExtraction } from '#lib/server/receiptEngines/schema';
import { TEST_RECEIPT, scoreTestReading, testReceiptImage } from '#lib/server/receiptEngines/testReceipt';
import { EngineFailure } from '#lib/server/receiptEngines/types';
import '#lib/server/receiptEngines/engines';

const TESTABLE: ExtraEngineId[] = ['openai', 'azure', 'local_model'];

/**
 * "Test": the saved settings of one engine read the built-in synthetic receipt (no
 * personal data, so no consent is needed). Answers the time taken, the items read
 * and whether the total matched, or an error code. Admins only; logged and counted.
 */
export const POST: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { engine?: unknown } | null;
	const id = TESTABLE.find(engine => engine === body?.engine);
	if (!id) return Response.json({ error: 'invalid_settings', field: 'engine' }, { status: 400 });
	const factory = engineFactory(id);
	if (!factory) return Response.json({ ok: false, error: 'unavailable' });
	const engine = factory(readEngineSettings(db), secretBox());
	const ready = engine.available();
	if (!ready.ok) return Response.json({ ok: false, error: ready.reason });
	const started = Date.now();
	let result: Record<string, unknown>;
	try {
		const reading = validateExtraction(await engine.extract(testReceiptImage(), TEST_RECEIPT.hints, AbortSignal.timeout(180_000)));
		if (!reading) throw new EngineFailure('invalid_answer');
		result = { ok: true, durationMs: Date.now() - started, ...scoreTestReading(reading) };
	} catch (failure) {
		result = { ok: false, durationMs: Date.now() - started, error: failure instanceof EngineFailure ? failure.code : 'failed' };
	}
	db.transaction(tx => {
		recordUsage(tx, id, user!.id, result.ok ? 'success' : 'failure');
		audit(tx, user!.id, 'engine_tested', { engine: id, ...result });
	});
	return Response.json(result);
};
