<script lang="ts">
	// Cost of the recipe for the servings shown, from the person's own receipt prices
	// and those shared with them. Loaded only from this server; hidden offline.
	import { t } from '#lib/i18n.svelte';
	import CostTotals from './CostTotals.svelte';
	import type { RecipeCost } from '#lib/recipeCostTypes';

	let { recipeId, servings }: { recipeId: string; servings: number } = $props();

	let cost = $state<RecipeCost | null>(null);
	let request = 0;

	$effect(() => {
		const id = recipeId;
		const wanted = Math.min(50, Math.max(1, servings));
		const current = ++request;
		const timer = setTimeout(async () => {
			try {
				const res = await fetch(`/api/recipes/${encodeURIComponent(id)}/cost?servings=${wanted}`);
				if (!res.ok) throw new Error();
				const data = await res.json() as RecipeCost;
				if (current === request) cost = data;
			} catch {
				if (current === request) cost = null;
			}
		}, 300);
		return () => clearTimeout(timer);
	});
</script>

{#if cost && cost.lines.length}
	<div class="rounded-xl px-4 py-3 mb-3 flex flex-col gap-1" data-recipe-cost
	     style="background-color: var(--bubble-container-bg); border: 1px solid var(--bubble-container-border)">
		<span class="text-xs font-semibold" style="color: var(--color-on-surface-variant)">{t.recipe_cost_title}</span>
		{#if cost.totals.length}
			<CostTotals totals={cost.totals} missing={cost.missing} staleAfterMonths={cost.staleAfterMonths} />
		{:else}
			<span class="text-xs" style="color: var(--color-on-surface-variant)">{t.recipe_cost_none}</span>
		{/if}
	</div>
{/if}
