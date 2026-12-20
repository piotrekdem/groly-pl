import { describe, expect, it } from 'vitest';
import { engineDecision, fallbackReason, formatElapsed, jobProgress, progressRatio } from './engineJob';

describe('engine job in the preview', () => {
	it('reads the progress of a running job and formats its time', () => {
		expect(jobProgress({ status: 'running', progress: { phase: 'generating_items', elapsedMs: 83_400, tokens: 310, itemsSoFar: 7 } }))
			.toEqual({ phase: 'generating_items', elapsedMs: 83_400, tokens: 310, itemsSoFar: 7 });
		expect(jobProgress({ status: 'running', progress: { phase: 'nope' as never, elapsedMs: 1, tokens: null, itemsSoFar: null } })).toBeNull();
		expect(jobProgress({ status: 'done', draft: {} })).toBeNull();
		expect([0, 7_900, 83_400, 600_000].map(formatElapsed)).toEqual(['0:00', '0:07', '1:23', '10:00']);
	});

	it('fills the bar by items against the expected count, and only moves without one', () => {
		const progress = { phase: 'generating_items' as const, elapsedMs: 0, tokens: 10, itemsSoFar: 0 };
		expect(progressRatio(progress, 17)).toBeCloseTo(0.1);
		expect(progressRatio({ ...progress, itemsSoFar: 17 }, 17)).toBeCloseTo(0.95);
		expect(progressRatio({ ...progress, itemsSoFar: 40 }, 17)).toBe(0.95);
		expect(progressRatio({ ...progress, itemsSoFar: null }, 17)).toBeNull();
		expect(progressRatio(progress, null)).toBeNull();
		expect(progressRatio({ ...progress, phase: 'validating' }, null)).toBe(0.97);
	});

	it('replaces an untouched preview with a better reading, offers it after edits, never applies a worse one', () => {
		const done = { status: 'done', draft: { items: [] } };
		expect(engineDecision({ ...done, better: true }, true)).toBe('apply');
		expect(engineDecision({ ...done, better: true }, false)).toBe('offer');
		expect(engineDecision({ ...done, better: false }, true)).toBe('worse');
		expect(engineDecision({ ...done, better: false }, false)).toBe('worse');
		expect(engineDecision({ status: 'fallback', reason: 'oom' }, true)).toBe('fallback');
		expect(engineDecision(null, true)).toBe('fallback');
	});

	it('names the cause of a fallback the user can understand', () => {
		for (const reason of ['timeout', 'busy', 'overloaded', 'parse_error', 'oom']) expect(fallbackReason({ status: 'fallback', reason })).toBe(reason);
		expect(fallbackReason({ status: 'fallback', reason: 'not_configured' })).toBeNull();
	});
});
