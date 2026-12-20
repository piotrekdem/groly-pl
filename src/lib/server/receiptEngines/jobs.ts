// Engine readings that take longer than a request may (a local model needs up to
// 90 s, reverse proxies cut at 60–100 s) run as jobs: the scan answers at once with
// the built-in reading and a job id, the browser asks for the job every 2 s. Jobs
// and the photo they read live in memory only, for 10 minutes, for their user only.
import { randomUUID } from 'node:crypto';

export const JOB_TTL_MS = 10 * 60_000;
export const MAX_RUNNING_PER_USER = 2;
export const MAX_JOBS = 50;

export type JobOutcome = { status: 'done'; draft: unknown } | { status: 'fallback'; reason: string };
export type JobView = { status: 'running'; engine: string } | (JobOutcome & { engine: string });

type Job = { id: string; userId: string; engine: string; createdAt: number; outcome: JobOutcome | null; controller: AbortController };

const jobs = new Map<string, Job>();

/** Drops jobs older than the TTL and stops their work. */
export function sweepJobs(now = Date.now()): void {
	for (const [id, job] of jobs) {
		if (now - job.createdAt < JOB_TTL_MS) continue;
		job.controller.abort();
		jobs.delete(id);
	}
}

/**
 * Starts a job for the user, or answers null when the user already has as many
 * running as allowed (or the server holds too many): the built-in reading stays.
 */
export function startJob(userId: string, engine: string, work: (signal: AbortSignal) => Promise<JobOutcome>, now = Date.now()): string | null {
	sweepJobs(now);
	const running = [...jobs.values()].filter(job => job.userId === userId && !job.outcome).length;
	if (running >= MAX_RUNNING_PER_USER || jobs.size >= MAX_JOBS) return null;
	const job: Job = { id: randomUUID(), userId, engine, createdAt: now, outcome: null, controller: new AbortController() };
	jobs.set(job.id, job);
	void (async () => {
		let outcome: JobOutcome;
		try {
			outcome = await work(job.controller.signal);
		} catch {
			outcome = { status: 'fallback', reason: 'failed' };
		}
		// A swept job is gone: its answer is no longer wanted.
		if (jobs.get(job.id) === job) job.outcome = outcome;
	})();
	return job.id;
}

/** The job as its own user may see it; anyone else, or an expired job, gets null. */
export function jobFor(id: string, userId: string, now = Date.now()): JobView | null {
	sweepJobs(now);
	const job = jobs.get(id);
	if (!job || job.userId !== userId) return null;
	return job.outcome ? { ...job.outcome, engine: job.engine } : { status: 'running', engine: job.engine };
}

/** Tests only. */
export function clearJobs(): void {
	for (const job of jobs.values()) job.controller.abort();
	jobs.clear();
}
