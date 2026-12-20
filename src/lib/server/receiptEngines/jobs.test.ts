import { afterEach, describe, expect, it } from 'vitest';
import { JOB_RUN_MS, JOB_TTL_MS, MAX_RUNNING_PER_USER, clearJobs, jobFor, startJob } from './jobs';

const settle = () => new Promise(resolve => setImmediate(resolve));
afterEach(() => clearJobs());

describe('engine jobs in memory', () => {
	it('runs a job for its user only and keeps the outcome', async () => {
		let finish!: (value: { status: 'done'; draft: unknown }) => void;
		const id = startJob('alice', 'openai', () => new Promise(resolve => { finish = resolve; }))!;
		expect(jobFor(id, 'alice')).toMatchObject({ status: 'running', engine: 'openai', progress: { phase: 'analyzing_image', tokens: null, itemsSoFar: null } });
		expect(jobFor(id, 'bob')).toBeNull();
		expect(jobFor('nope', 'alice')).toBeNull();
		finish({ status: 'done', draft: { items: [] } });
		await settle();
		expect(jobFor(id, 'alice')).toMatchObject({ status: 'done', draft: { items: [] }, engine: 'openai' });
	});

	it('turns a crashed job into a fallback without its error text', async () => {
		const id = startJob('alice', 'azure', async () => { throw new Error('secret 1234'); })!;
		await settle();
		const view = jobFor(id, 'alice');
		expect(view).toMatchObject({ status: 'fallback', reason: 'failed', engine: 'azure' });
		expect(JSON.stringify(view)).not.toContain('1234');
	});

	it('ends a job as a timeout after 10 minutes, stops its work and forgets it 10 minutes later', async () => {
		let signal!: AbortSignal;
		const id = startJob('alice', 'openai', given => { signal = given; return new Promise(() => {}); }, 1_000)!;
		expect(jobFor(id, 'alice', 1_000 + JOB_RUN_MS - 1)).toMatchObject({ status: 'running', progress: { elapsedMs: JOB_RUN_MS - 1 } });
		expect(jobFor(id, 'alice', 1_000 + JOB_RUN_MS)).toMatchObject({ status: 'fallback', reason: 'timeout' });
		expect(signal.aborted).toBe(true);
		expect(jobFor(id, 'alice', 1_000 + JOB_RUN_MS + JOB_TTL_MS - 1)?.status).toBe('fallback');
		expect(jobFor(id, 'alice', 1_000 + JOB_RUN_MS + JOB_TTL_MS)).toBeNull();
	});

	it('shows the progress the work reports, keeping counts a later report does not have', async () => {
		let report!: (progress: { phase: 'generating_items' | 'validating'; tokens: number | null; itemsSoFar: number | null }) => void;
		const id = startJob('alice', 'local_model', (_signal, progress) => { report = progress; return new Promise(() => {}); }, Date.now())!;
		report({ phase: 'generating_items', tokens: 120, itemsSoFar: 3 });
		expect(jobFor(id, 'alice')).toMatchObject({ progress: { phase: 'generating_items', tokens: 120, itemsSoFar: 3 } });
		report({ phase: 'validating', tokens: null, itemsSoFar: null });
		expect(jobFor(id, 'alice')).toMatchObject({ progress: { phase: 'validating', tokens: 120, itemsSoFar: 3 } });
	});

	it('limits running jobs per user', () => {
		for (let index = 0; index < MAX_RUNNING_PER_USER; index++) expect(startJob('alice', 'openai', () => new Promise(() => {}))).not.toBeNull();
		expect(startJob('alice', 'openai', () => new Promise(() => {}))).toBeNull();
		expect(startJob('bob', 'openai', () => new Promise(() => {}))).not.toBeNull();
	});
});
