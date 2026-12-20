// Engine readings that take longer than a request may (a local model on an older
// CPU needs minutes, reverse proxies cut at 60–100 s) run as jobs: the scan (or the
// admin's "Test") answers at once with a job id, the browser asks for the job every
// 2 s and sees its progress. A job may run for 10 minutes; its result stays 10 more
// minutes. Jobs live in memory only, for their user only.
import { randomUUID } from 'node:crypto';
import type { EngineProgress, ProgressReport } from './types';

/** The longest a job may run before it ends as a timeout. */
export const JOB_RUN_MS = 10 * 60_000;
/** How long a finished job's result stays to be fetched. */
export const JOB_TTL_MS = 10 * 60_000;
export const MAX_RUNNING_PER_USER = 2;
export const MAX_JOBS = 50;

export type JobOutcome = { status: 'done'; [key: string]: unknown } | { status: 'fallback'; reason: string; [key: string]: unknown };
export type JobProgress = EngineProgress & { elapsedMs: number };
export type JobView = { status: 'running'; engine: string; progress: JobProgress } | (JobOutcome & { engine: string; elapsedMs: number });

type Job = {
	id: string; userId: string; engine: string; createdAt: number; finishedAt: number | null;
	outcome: JobOutcome | null; controller: AbortController; progress: EngineProgress;
};

const jobs = new Map<string, Job>();

/** Stops jobs that ran too long (a timeout outcome) and drops results nobody fetched in time. */
export function sweepJobs(now = Date.now()): void {
	for (const [id, job] of jobs) {
		if (!job.outcome && now - job.createdAt >= JOB_RUN_MS) {
			job.controller.abort();
			job.outcome = { status: 'fallback', reason: 'timeout' };
			job.finishedAt = now;
			continue;
		}
		if (job.outcome && now - (job.finishedAt ?? job.createdAt) >= JOB_TTL_MS) jobs.delete(id);
	}
}

/**
 * Starts a job for the user, or answers null when the user already has as many
 * running as allowed (or the server holds too many): the built-in reading stays.
 * The work reports its progress; a later report keeps the token and item counts
 * an earlier one had when it has none of its own.
 */
export function startJob(userId: string, engine: string, work: (signal: AbortSignal, progress: ProgressReport) => Promise<JobOutcome>, now = Date.now()): string | null {
	sweepJobs(now);
	const running = [...jobs.values()].filter(job => job.userId === userId && !job.outcome).length;
	if (running >= MAX_RUNNING_PER_USER || jobs.size >= MAX_JOBS) return null;
	const job: Job = {
		id: randomUUID(), userId, engine, createdAt: now, finishedAt: null, outcome: null, controller: new AbortController(),
		progress: { phase: 'analyzing_image', tokens: null, itemsSoFar: null }
	};
	jobs.set(job.id, job);
	const report: ProgressReport = next => {
		if (job.outcome) return;
		job.progress = { phase: next.phase, tokens: next.tokens ?? job.progress.tokens, itemsSoFar: next.itemsSoFar ?? job.progress.itemsSoFar };
	};
	void (async () => {
		let outcome: JobOutcome;
		try {
			outcome = await work(job.controller.signal, report);
		} catch {
			outcome = { status: 'fallback', reason: 'failed' };
		}
		// A job that timed out or was dropped keeps what it has.
		if (jobs.get(job.id) === job && !job.outcome) { job.outcome = outcome; job.finishedAt = Date.now(); }
	})();
	return job.id;
}

/** The job as its own user may see it; anyone else, or an expired job, gets null. */
export function jobFor(id: string, userId: string, now = Date.now()): JobView | null {
	sweepJobs(now);
	const job = jobs.get(id);
	if (!job || job.userId !== userId) return null;
	if (job.outcome) return { ...job.outcome, engine: job.engine, elapsedMs: (job.finishedAt ?? now) - job.createdAt };
	return { status: 'running', engine: job.engine, progress: { ...job.progress, elapsedMs: Math.max(0, now - job.createdAt) } };
}

/** Tests only. */
export function clearJobs(): void {
	for (const job of jobs.values()) job.controller.abort();
	jobs.clear();
}
