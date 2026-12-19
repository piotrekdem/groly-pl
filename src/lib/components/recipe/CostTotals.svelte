<script lang="ts">
	// Sums per currency (PLN and EUR apart), cost of one serving, and what is missing or stale.
	import { recipeCostPartial, recipeCostPerServing, shoppingCartStale, shoppingEstimateStale } from '#lib/i18n.svelte';
	import { currentLang } from '#lib/i18n.svelte';
	import { formatMoney } from '#lib/shoppingMoney';
	import type { CostMissing, CostTotal } from '#lib/recipeCostTypes';

	let { totals, missing, staleAfterMonths }: { totals: CostTotal[]; missing: CostMissing | number; staleAfterMonths: number } = $props();

	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const missingCount = $derived(typeof missing === 'number' ? missing : missing.no_price + missing.unit_mismatch + missing.unknown_quantity);
	const staleCount = $derived(totals.reduce((sum, total) => sum + total.stale, 0));
</script>

<span class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5" data-cost-totals>
	{#each totals as total (total.currency)}
		<span class="text-sm font-bold" style="color: var(--color-on-surface)" data-currency={total.currency}>≈ {money(total.total, total.currency)}</span>
		<span class="text-xs" style="color: var(--color-on-surface-variant)">{recipeCostPerServing(money(total.perServing, total.currency))}</span>
	{/each}
	{#if missingCount > 0}<span class="text-[11px]" style="color: var(--color-on-surface-variant)">{recipeCostPartial(missingCount)}</span>{/if}
	{#if staleCount > 0}<span class="text-[11px] font-semibold" style="color: #B45309" title={shoppingEstimateStale(staleAfterMonths)} data-stale>{shoppingCartStale(staleCount)}</span>{/if}
</span>
