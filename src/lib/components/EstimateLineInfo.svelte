<script lang="ts">
	// One list entry in the server's estimate: the cost with the store and date of the
	// price used, an "old price" mark past the stale limit, or why there is no cost.
	import { t, currentLang, shoppingEstimateStale } from '#lib/i18n.svelte';
	import { formatMoney } from '#lib/shoppingMoney';
	import { displayDate } from '#lib/dateDisplay';
	import { unitLabel } from '#lib/shoppingUnits';
	import { lineUnitPrice, showsLineStatus, type EstimateLine, type ListEstimate } from '#lib/listEstimate';

	let { line, estimate, compact = false }: { line: EstimateLine; estimate: ListEstimate; compact?: boolean } = $props();

	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const perUnit = $derived(lineUnitPrice(line));
	const source = $derived(line.price
		? [line.price.storeName ?? t.shopping_estimate_no_store, displayDate(new Date(line.price.purchasedAt), { day: 'numeric', month: 'short', year: 'numeric' })].join(' · ')
		: '');
	const statusText = $derived(line.status === 'no_price' ? t.shopping_estimate_status_no_price
		: line.status === 'unit_mismatch' ? t.shopping_estimate_status_unit_mismatch
		: line.status === 'unknown_quantity' ? t.shopping_estimate_status_unknown_quantity : '');
	const staleTitle = $derived(shoppingEstimateStale(estimate.staleAfterMonths));
	const perUnitText = $derived(perUnit ? `${money(perUnit.price, perUnit.currency)}${perUnit.unit ? ` / ${unitLabel(perUnit.unit, { piece: t.shopping_unit_piece, pack: t.shopping_unit_pack })}` : ''}` : '');
	const visible = $derived(line.status === 'priced' || showsLineStatus(line, estimate));
</script>

{#if visible}
	{#if compact}
		<p class="estimate-line compact" title={[perUnitText, source, line.price?.stale ? staleTitle : ''].filter(Boolean).join(' · ')}>
			{#if line.status === 'priced' && line.cost !== null && line.currency}
				<span class="estimate-cost">{line.match?.approximate ? '≈ ' : ''}{money(line.cost, line.currency)}</span>
				{#if line.price?.stale}<span class="estimate-stale" title={staleTitle}>{t.shopping_estimate_stale_badge}</span>{/if}
				<span class="estimate-source">{source}</span>
			{:else}
				<span class="estimate-status">{statusText}</span>
			{/if}
		</p>
	{:else}
		<p class="estimate-line">
			{#if line.status === 'priced' && line.cost !== null && line.currency}
				<span class="estimate-cost" title={line.match?.approximate ? t.shopping_estimate_approximate : undefined}>{line.match?.approximate ? '≈ ' : ''}{money(line.cost, line.currency)}</span>
				{#if perUnitText}<span> · {perUnitText}</span>{/if}
			{:else}
				<span class="estimate-status">{statusText}</span>
				{#if perUnitText}<span> · {t.shopping_last_price} {perUnitText}</span>{/if}
			{/if}
			{#if source}<span class="estimate-source"> · {source}</span>{/if}
			{#if line.price?.sourceUsername}<span class="estimate-source"> · {line.price.sourceUsername}</span>{/if}
			{#if line.price?.stale}<span class="estimate-stale" title={staleTitle}>{t.shopping_estimate_stale_badge}</span>{/if}
		</p>
	{/if}
{/if}

<style>
	.estimate-line {
		padding: 0 1rem 0.5rem;
		font-size: 0.75rem;
		line-height: 1rem;
		color: var(--color-on-surface-variant);
		font-variant-numeric: tabular-nums;
	}
	.estimate-line.compact {
		margin-top: 0.25rem;
		padding: 0;
		text-align: center;
		font-size: 11px;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.125rem;
	}
	.estimate-cost {
		font-weight: 600;
		color: var(--color-primary);
	}
	.compact .estimate-source {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 10px;
	}
	.estimate-status {
		font-style: italic;
	}
	.estimate-stale {
		display: inline-block;
		margin-left: 0.375rem;
		border-radius: 9999px;
		padding: 0 0.375rem;
		font-size: 10px;
		font-weight: 600;
		background-color: color-mix(in srgb, #d97706 16%, transparent);
		color: #b45309;
	}
	.compact .estimate-stale {
		margin-left: 0;
	}
</style>
