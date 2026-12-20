// Browser side of the shopping-list estimate. The server works out every price,
// quantity and store sum (GET /api/shopping-hub/estimate); this module only
// fetches the result and prepares it for display. Nothing is computed from raw
// prices here, and amounts in different currencies are never added together.
import { catalogUnitPrice } from '#lib/shoppingUnits';
import type { EstimateLine, ListEstimate, StoreEstimate } from '#lib/shoppingEstimateTypes';

export type { EstimateLine, ListEstimate, StoreEstimate };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Accepts a response body only when it has the estimate's shape. */
export function readListEstimate(value: unknown): ListEstimate | null {
	if (!isObject(value) || !Array.isArray(value.lines) || !Array.isArray(value.totals) || !isObject(value.missing)) return null;
	return {
		lines: value.lines as EstimateLine[],
		totals: value.totals as ListEstimate['totals'],
		missing: value.missing as ListEstimate['missing'],
		stores: Array.isArray(value.stores) ? value.stores as StoreEstimate[] : [],
		staleAfterMonths: typeof value.staleAfterMonths === 'number' ? value.staleAfterMonths : 12
	};
}

/** The estimate of one list; null offline, on errors or without access (the list stays usable). */
export async function fetchListEstimate(listId: string, options: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<ListEstimate | null> {
	if (!listId) return null;
	try {
		const response = await (options.fetch ?? fetch)(`/api/shopping-hub/estimate?listId=${encodeURIComponent(listId)}`, { cache: 'no-store', signal: options.signal });
		return response.ok ? readListEstimate(await response.json()) : null;
	} catch {
		return null;
	}
}

export function estimateLinesById(estimate: ListEstimate | null): Map<string, EstimateLine> {
	return new Map((estimate?.lines ?? []).map(line => [line.itemId, line]));
}

/** Price per unit of the price used for a line ("4,99 zł / kg"), or null. */
export function lineUnitPrice(line: EstimateLine): { price: number; unit: string | null; currency: string } | null {
	if (!line.price) return null;
	// Per kg or l for a price per g or ml; nothing for one that rounds to 0,00.
	const shown = catalogUnitPrice({ price: line.price.price, quantity: line.price.quantity, unit: line.price.unit });
	return shown === null ? null : { price: shown.amount, unit: shown.unit, currency: line.price.currency };
}

/** Whether an entry's own status deserves a note: a missing price only when the list uses prices at all. */
export function showsLineStatus(line: EstimateLine, estimate: ListEstimate): boolean {
	if (line.status === 'priced') return false;
	if (line.status !== 'no_price') return true;
	return estimate.lines.some(other => other.price !== null);
}

/** The cheapest store: only a store the server marked cheapest (every entry priced, one currency). */
export function cheapestStores(estimate: ListEstimate | null): StoreEstimate[] {
	return (estimate?.stores ?? []).filter(store => store.cheapest && store.complete);
}

/** Names of the entries a store has no price for, in list order. */
export function missingNames(store: StoreEstimate, estimate: ListEstimate): string[] {
	const byId = estimateLinesById(estimate);
	return store.missingItemIds.map(id => byId.get(id)?.name).filter((name): name is string => !!name);
}
