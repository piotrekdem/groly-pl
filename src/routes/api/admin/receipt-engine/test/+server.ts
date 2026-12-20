import type { RequestHandler } from './$types';
import { adminGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { secretBox } from '#lib/server/secretBox';
import { audit, readEngineSettings, recordUsage } from '#lib/server/receiptEngines/settings';
import { ENGINE_READ_TIMEOUT_MS, engineFactory, type ExtraEngineId } from '#lib/server/receiptEngines/orchestrator';
import { jobFor, startJob } from '#lib/server/receiptEngines/jobs';
import { validateExtraction } from '#lib/server/receiptEngines/schema';
import { TEST_RECEIPT, scoreTestReading, testReceiptImage } from '#lib/server/receiptEngines/testReceipt';
import { EngineFailure } from '#lib/server/receiptEngines/types';
import '#lib/server/receiptEngines/engines';

const TESTABLE: ExtraEngineId[] = ['openai', 'azure', 'local_model'];

/**
 * "Test": the saved settings of one engine read the built-in synthetic receipt (no
 * personal data, so no consent is needed). It runs as a job, like a receipt scan
 * and in the same queue of the local model, so that a slow CPU is not cut off by a
 * proxy: the answer is the job id, GET ?job= gives its progress and then the time
 * taken, the items read and whether the total matched, or the cause of the failure
 * (timeout, busy, parse_error, oom, …). Admins only; logged and counted.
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
	const userId = user!.id;
	const job = startJob(userId, id, async (signal, progress) => {
		const started = Date.now();
		const limited = AbortSignal.any([signal, AbortSignal.timeout(ENGINE_READ_TIMEOUT_MS)]);
		let result: Record<string, unknown>;
		try {
			progress({ phase: 'analyzing_image', tokens: null, itemsSoFar: null });
			const answer = await engine.extract(testReceiptImage(), TEST_RECEIPT.hints, limited, progress);
			progress({ phase: 'validating', tokens: null, itemsSoFar: null });
			const reading = validateExtraction(answer);
			if (!reading) throw new EngineFailure('invalid_answer');
			result = { ok: true, durationMs: Date.now() - started, ...scoreTestReading(reading) };
		} catch (failure) {
			const code = limited.aborted && !(failure instanceof EngineFailure && failure.code === 'oom') ? 'timeout'
				: failure instanceof EngineFailure ? failure.code : 'failed';
			result = { ok: false, durationMs: Date.now() - started, error: code };
		}
		db.transaction(tx => {
			recordUsage(tx, id, userId, result.ok ? 'success' : 'failure');
			audit(tx, userId, 'engine_tested', { engine: id, ...result });
		});
		return { status: 'done', result };
	});
	if (!job) return Response.json({ ok: false, error: 'busy' });
	return Response.json({ job });
};

/** The progress of a test started by this admin, then its result. */
export const GET: RequestHandler = async (event) => {
	const { error, user } = adminGuard(event);
	if (error) return error;
	const view = jobFor(event.url.searchParams.get('job') ?? '', user!.id);
	if (!view) return Response.json({ error: 'not_found' }, { status: 404 });
	return Response.json(view, { headers: { 'Cache-Control': 'no-store' } });
};
