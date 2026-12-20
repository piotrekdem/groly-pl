<script lang="ts">
	// Progress of a more accurate reading: the phase, the time it takes and, when the
	// engine streams its answer, how many items it has written. The bar fills by items
	// when a count is expected, otherwise it only moves.
	import { onDestroy } from 'svelte';
	import { t, receiptEngineProgressElapsed, receiptEngineProgressItems } from '#lib/i18n.svelte';
	import { formatElapsed, progressRatio, type EngineJobProgress } from '#lib/receipts/engineJob';

	let { progress, expected = null }: { progress: EngineJobProgress | null; expected?: number | null } = $props();

	const messages = t as unknown as Record<string, string>;
	// The server's elapsed time comes every 2 s; between answers the clock runs here.
	let receivedAt = $state(Date.now());
	let now = $state(Date.now());
	$effect(() => { void progress; receivedAt = Date.now(); now = receivedAt; });
	const timer = setInterval(() => { now = Date.now(); }, 1000);
	onDestroy(() => clearInterval(timer));

	const elapsed = $derived(progress ? progress.elapsedMs + Math.max(0, now - receivedAt) : 0);
	const ratio = $derived(progress ? progressRatio(progress, expected) : null);
</script>

<div class="engine-progress" data-testid="engine-progress" data-phase={progress?.phase ?? 'analyzing_image'}>
	<div class="engine-progress-bar" role="progressbar" aria-label={t.receipt_engine_progress_label}
		aria-valuemin="0" aria-valuemax="100" aria-valuenow={ratio === null ? undefined : Math.round(ratio * 100)}>
		<span class:moving={ratio === null} style:width={ratio === null ? undefined : `${Math.round(ratio * 100)}%`}></span>
	</div>
	<p class="engine-progress-text">
		<b>{messages[`receipt_engine_phase_${progress?.phase ?? 'analyzing_image'}`]}</b>
		· {receiptEngineProgressElapsed(formatElapsed(elapsed))}
		{#if progress?.itemsSoFar !== null && progress?.itemsSoFar !== undefined}· <span data-testid="engine-progress-items">{receiptEngineProgressItems(progress.itemsSoFar)}</span>{/if}
	</p>
</div>

<style>
	.engine-progress { display: grid; gap: 4px; }
	.engine-progress-bar { position: relative; height: 6px; border-radius: 999px; background: var(--color-surface-container-high, var(--color-surface-container)); overflow: hidden; }
	.engine-progress-bar span { position: absolute; inset: 0 auto 0 0; display: block; background: var(--color-primary); border-radius: inherit; transition: width .4s ease; }
	.engine-progress-bar span.moving { width: 30%; animation: engine-progress-move 1.6s ease-in-out infinite; }
	.engine-progress-text { font-size: 12px; color: var(--color-on-surface-variant); }
	@keyframes engine-progress-move { from { left: -30%; } to { left: 100%; } }
	@media (prefers-reduced-motion: reduce) { .engine-progress-bar span.moving { animation: none; left: 0; width: 100%; opacity: .35; } }
</style>
