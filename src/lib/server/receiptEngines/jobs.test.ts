import { afterEach, describe, expect, it } from 'vitest';
import { JOB_TTL_MS, MAX_RUNNING_PER_USER, clearJobs, jobFor, startJob } from './jobs';

const settle = () => new Promise(resolve => setImmediate(resolve));
afterEach(() => clearJobs());

describe('engine jobs in memory', () => {
	it('runs a job for its user only and keeps the outcome', async () => {
		let finish!: (value: { status: 'done'; draft: unknown }) => void;
		const id = startJob('alice', 'openai', () => new Promise(resolve => { finish = resolve; }))!;
		expect(jobFor(id, 'alice')).toEqual({ status: 'running', engine: 'openai' });
		expect(jobFor(id, 'bob')).toBeNull();
		expect(jobFor('nope', 'alice')).toBeNull();
		finish({ status: 'done', draft: { items: [] } });
		await settle();
		expect(jobFor(id, 'alice')).toEqual({ status: 'done', draft: { items: [] }, engine: 'openai' });
	});

	it('turns a crashed job into a fallback without its error text', async () => {
		const id = startJob('alice', 'azure', async () => { throw new Error('secret 1234'); })!;
		await settle();
		expect(jobFor(id, 'alice')).toEqual({ status: 'fallback', reason: 'failed', engine: 'azure' });
	});

	it('forgets jobs after 10 minutes and stops their work', async () => {
		let signal!: AbortSignal;
		const id = startJob('alice', 'openai', given => { signal = given; return new Promise(() => {}); }, 1_000)!;
		expect(jobFor(id, 'alice', 1_000 + JOB_TTL_MS - 1)?.status).toBe('running');
		expect(jobFor(id, 'alice', 1_000 + JOB_TTL_MS)).toBeNull();
		expect(signal.aborted).toBe(true);
	});

	it('limits running jobs per user', () => {
		for (let index = 0; index < MAX_RUNNING_PER_USER; index++) expect(startJob('alice', 'openai', () => new Promise(() => {}))).not.toBeNull();
		expect(startJob('alice', 'openai', () => new Promise(() => {}))).toBeNull();
		expect(startJob('bob', 'openai', () => new Promise(() => {}))).not.toBeNull();
	});
});
