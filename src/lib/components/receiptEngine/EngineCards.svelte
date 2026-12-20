<script lang="ts">
	// The four receipt reading engines as radio cards with the same rows, so they can
	// be compared at a glance. Shared by the first setup screen and the admin panel.
	import { t, currentLang, receiptEngineMemoryTooSmall } from '#lib/i18n.svelte';

	type EngineId = 'tesseract' | 'local_model' | 'azure' | 'openai';
	type Memory = { availableBytes: number; neededBytes: number; enough: boolean } | null;
	let { selected = $bindable<EngineId>('tesseract'), memory = null, name = 'receipt-engine' }: { selected?: EngineId; memory?: Memory; name?: string } = $props();

	const messages = t as unknown as Record<string, string>;
	const ENGINES: EngineId[] = ['tesseract', 'local_model', 'azure', 'openai'];
	const ROWS = ['speed', 'accuracy', 'privacy', 'requires', 'for_whom'] as const;
	const gb = (bytes: number) => new Intl.NumberFormat(currentLang(), { maximumFractionDigits: 1 }).format(bytes / 1024 ** 3);
	const blocked = (engine: EngineId) => engine === 'local_model' && memory !== null && !memory.enough && selected !== 'local_model';
</script>

<div class="engine-cards" role="radiogroup" aria-label={t.receipt_engine_panel_title}>
	{#each ENGINES as engine (engine)}
		<label class="engine-card" class:engine-card-selected={selected === engine} class:engine-card-disabled={blocked(engine)} data-engine={engine}>
			<span class="engine-card-head">
				<input type="radio" {name} value={engine} bind:group={selected} disabled={blocked(engine)} />
				<span class="engine-card-title">{messages[`receipt_engine_card_${engine}_title`]}</span>
				{#if engine === 'tesseract'}<span class="engine-card-badge">{t.receipt_engine_default_badge}</span>{/if}
			</span>
			<dl class="engine-card-rows">
				{#each ROWS as row (row)}
					<div class:engine-card-warn={row === 'privacy' && (engine === 'azure' || engine === 'openai')}>
						<dt>{messages[`receipt_engine_row_${row}`]}</dt>
						<dd>{messages[`receipt_engine_${engine}_${row}`]}</dd>
					</div>
				{/each}
			</dl>
			{#if engine === 'local_model' && memory && !memory.enough}
				<p class="engine-card-note" data-testid="engine-memory">{receiptEngineMemoryTooSmall(gb(memory.availableBytes), gb(memory.neededBytes))}</p>
			{/if}
		</label>
	{/each}
</div>
<p class="engine-cards-fallback">{t.receipt_engine_fallback_note}</p>

<style>
	.engine-cards { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); }
	.engine-card { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1.5px solid var(--bubble-container-border, var(--color-outline)); border-radius: 16px; background: var(--color-surface); cursor: pointer; }
	.engine-card-selected { border-color: var(--color-primary); box-shadow: 0 0 0 1px var(--color-primary) inset; }
	.engine-card-disabled { opacity: .55; cursor: not-allowed; }
	.engine-card-head { display: flex; align-items: center; gap: 8px; }
	.engine-card-title { flex: 1; font-size: 14px; font-weight: 650; color: var(--color-on-surface); }
	.engine-card-badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--color-surface-container); color: var(--color-primary); }
	.engine-card-rows { display: grid; gap: 6px; margin: 0; }
	.engine-card-rows dt { font-size: 11px; font-weight: 600; color: var(--color-on-surface-variant); }
	.engine-card-rows dd { margin: 0; font-size: 12.5px; color: var(--color-on-surface); }
	.engine-card-warn dd { font-weight: 650; color: #b45309; }
	.engine-card-note { font-size: 12px; color: var(--color-error); }
	.engine-cards-fallback { margin-top: 8px; font-size: 12px; color: var(--color-on-surface-variant); }
</style>
