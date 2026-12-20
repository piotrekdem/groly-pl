// The browser side of an engine job (a more accurate reading after the built-in
// one): what its progress shows and what the preview does with its answer.

export type EnginePhase = 'loading_model' | 'analyzing_image' | 'generating_items' | 'validating';
export type EngineJobProgress = { phase: EnginePhase; elapsedMs: number; tokens: number | null; itemsSoFar: number | null };
export type EngineQuality = { items: number; difference: number | null; ocrItems: number; ocrDifference: number | null };
export type EngineJobBody = {
	status?: string; reason?: string; better?: boolean; draft?: unknown; progress?: EngineJobProgress; quality?: EngineQuality; elapsedMs?: number;
} | null;

const PHASES: EnginePhase[] = ['loading_model', 'analyzing_image', 'generating_items', 'validating'];

/** The progress of a running job as the server sent it, or null when it is not one. */
export function jobProgress(body: EngineJobBody): EngineJobProgress | null {
	const progress = body?.status === 'running' ? body.progress : null;
	if (!progress || !PHASES.includes(progress.phase)) return null;
	const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
	return { phase: progress.phase, elapsedMs: count(progress.elapsedMs) ?? 0, tokens: count(progress.tokens), itemsSoFar: count(progress.itemsSoFar) };
}

/** "0:07", "2:45", "10:00". */
export function formatElapsed(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * How full the bar is (0–1), when it can be told: items written against the items
 * expected (the printed count, else the built-in reading's lines), never full before
 * the answer is checked. null: no count to go by, the bar only moves.
 */
export function progressRatio(progress: EngineJobProgress, expected: number | null): number | null {
	if (progress.phase === 'validating') return 0.97;
	if (progress.itemsSoFar === null || !expected || expected <= 0) return null;
	return Math.min(0.95, 0.1 + 0.85 * (progress.itemsSoFar / expected));
}

/**
 * What the preview does with a finished job: a better reading replaces an untouched
 * preview at once ("apply") or is offered after the user's edits ("offer"); a worse
 * one never replaces the built-in draft and is only offered to look at ("worse");
 * anything else leaves the built-in reading ("fallback", with its reason).
 */
export function engineDecision(body: EngineJobBody, pristine: boolean): 'apply' | 'offer' | 'worse' | 'fallback' {
	if (body?.status !== 'done' || !body.draft) return 'fallback';
	if (body.better === false) return 'worse';
	return pristine ? 'apply' : 'offer';
}

const REASONS = ['timeout', 'busy', 'overloaded', 'parse_error', 'oom'];

/** The reason worth naming to the user, or null for a plain fallback. */
export function fallbackReason(body: EngineJobBody): string | null {
	return body?.status === 'fallback' && body.reason && REASONS.includes(body.reason) ? body.reason : null;
}
