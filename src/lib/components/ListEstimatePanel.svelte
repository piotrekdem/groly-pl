<script lang="ts">
	// The estimate of a shopping list as the server works it out: one sum per currency
	// (PLN and EUR never added together), what could not be priced, and the basket
	// store by store. Only a store the server marked cheapest is shown as the cheapest.
	import { t, currentLang, shoppingCartPriced, shoppingCartWithoutPrice, shoppingCartUnknownQuantity, shoppingCartUnitMismatch, shoppingCartStale, shoppingEstimateStale, shoppingStoreCoverage, shoppingStoreMissing } from '#lib/i18n.svelte';
	import { formatMoney } from '#lib/shoppingMoney';
	import { displayDate } from '#lib/dateDisplay';
	import { cheapestStores, missingNames, type ListEstimate } from '#lib/listEstimate';

	let { estimate, storesOpen = false }: { estimate: ListEstimate; storesOpen?: boolean } = $props();

	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const dateText = (value: number) => displayDate(new Date(value), { day: 'numeric', month: 'short', year: 'numeric' });
	const cheapest = $derived(new Set(cheapestStores(estimate).map(store => store.storeName)));
	const pricedCount = $derived(estimate.lines.filter(line => line.status === 'priced').length);
	const staleCount = $derived(estimate.totals.reduce((sum, total) => sum + total.stale, 0));
	const range = $derived(estimate.totals.length
		? [Math.min(...estimate.totals.map(total => total.oldestPriceAt)), Math.max(...estimate.totals.map(total => total.newestPriceAt))]
		: null);
</script>

<div class="estimate-panel">
	<div class="flex items-start justify-between gap-3">
		<div class="min-w-0">
			<p class="text-xs muted">{t.shopping_cart_estimate_title}</p>
			{#if estimate.totals.length}
				{#each estimate.totals as total (total.currency)}
					<p class="text-xl font-bold tabular-nums">{money(total.total, total.currency)}</p>
				{/each}
				{#if range}<p class="text-[11px] muted">{range[0] === range[1] ? dateText(range[0]) : `${dateText(range[0])} – ${dateText(range[1])}`}</p>{/if}
			{:else}
				<p class="text-sm muted">{t.shopping_estimate_empty}</p>
			{/if}
		</div>
		<div class="shrink-0 text-right text-xs muted">
			<p>{shoppingCartPriced(pricedCount)}</p>
			{#if estimate.missing.no_price > 0}<p>{shoppingCartWithoutPrice(estimate.missing.no_price)}</p>{/if}
			{#if estimate.missing.unit_mismatch > 0}<p>{shoppingCartUnitMismatch(estimate.missing.unit_mismatch)}</p>{/if}
			{#if estimate.missing.unknown_quantity > 0}<p>{shoppingCartUnknownQuantity(estimate.missing.unknown_quantity)}</p>{/if}
			{#if staleCount > 0}<p class="stale-text" title={shoppingEstimateStale(estimate.staleAfterMonths)}>{shoppingCartStale(staleCount)}</p>{/if}
		</div>
	</div>

	{#if estimate.stores.length}
		<details class="mt-2" open={storesOpen}>
			<summary class="cursor-pointer text-sm font-semibold">{t.shopping_store_compare_title} ({estimate.stores.length})</summary>
			<ul class="mt-2 flex flex-col gap-2">
				{#each estimate.stores as store (store.storeName)}
					{@const missing = missingNames(store, estimate)}
					<li class="store-row" class:cheapest={cheapest.has(store.storeName)}>
						<div class="flex items-start justify-between gap-2">
							<div class="min-w-0">
								<p class="truncate text-sm font-semibold">{store.storeName}</p>
								<p class="text-xs muted">{shoppingStoreCoverage(store.priced, store.priced + store.missing)}</p>
							</div>
							<div class="shrink-0 text-right">
								{#each store.totals as total (total.currency)}
									<p class="text-sm font-bold tabular-nums">{money(total.total, total.currency)}</p>
								{/each}
								{#if cheapest.has(store.storeName)}
									<span class="badge badge-cheapest">{t.shopping_store_cheapest}</span>
								{:else if !store.complete}
									<span class="badge">{t.shopping_store_partial}</span>
								{/if}
							</div>
						</div>
						{#if missing.length}<p class="mt-1 truncate text-xs muted" title={missing.join(', ')}>{shoppingStoreMissing(missing.join(', '))}</p>{/if}
						{#if store.stale > 0}<p class="text-[11px] stale-text">{shoppingCartStale(store.stale)}</p>{/if}
					</li>
				{/each}
			</ul>
		</details>
	{:else if estimate.lines.length && pricedCount}
		<p class="mt-2 text-xs muted">{t.shopping_store_compare_empty}</p>
	{/if}
</div>

<style>
	.muted {
		color: var(--color-on-surface-variant);
	}
	.stale-text {
		color: #b45309;
	}
	.store-row {
		border-radius: 0.75rem;
		padding: 0.5rem 0.75rem;
		background-color: var(--color-surface);
	}
	.store-row.cheapest {
		box-shadow: inset 0 0 0 2px var(--color-primary);
	}
	.badge {
		display: inline-block;
		margin-top: 0.125rem;
		border-radius: 9999px;
		padding: 0 0.5rem;
		font-size: 10px;
		font-weight: 600;
		background-color: var(--color-surface-high);
		color: var(--color-on-surface-variant);
	}
	.badge-cheapest {
		background-color: var(--color-primary);
		color: var(--color-on-primary);
	}
</style>
