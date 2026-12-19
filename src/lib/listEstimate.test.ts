import { describe, expect, it, vi } from 'vitest';
import { cheapestStores, estimateLinesById, fetchListEstimate, lineUnitPrice, missingNames, readListEstimate, showsLineStatus, type EstimateLine, type ListEstimate, type StoreEstimate } from './listEstimate';

const price = (value: number, quantity: number, unit: string | null, storeName: string | null, currency = 'PLN', stale = false) =>
	({ price: value, quantity, unit, storeName, currency, purchasedAt: Date.UTC(2026, 11, 1), productName: null, sourceUsername: null, stale });
const line = (itemId: string, name: string, status: EstimateLine['status'], extra: Partial<EstimateLine> = {}): EstimateLine =>
	({ itemId, name, quantityInfo: null, status, match: null, quantity: null, price: null, cost: null, currency: null, ...extra });
const store = (storeName: string, extra: Partial<StoreEstimate> = {}): StoreEstimate =>
	({ storeName, totals: [], priced: 0, missing: 0, missingItemIds: [], complete: false, cheapest: false, stale: 0, oldestPriceAt: 0, newestPriceAt: 0, ...extra });

const estimate: ListEstimate = {
	lines: [
		line('a', 'Mleko', 'priced', { price: price(7.98, 2, 'l', 'Lidl'), cost: 7.98, currency: 'PLN' }),
		line('b', 'Masło', 'no_price'),
		line('c', 'Ser', 'unit_mismatch', { price: price(30, 1, 'kg', 'Biedronka') })
	],
	totals: [{ currency: 'PLN', total: 7.98, priced: 1, stale: 0, oldestPriceAt: 1, newestPriceAt: 1 }],
	missing: { no_price: 1, unit_mismatch: 1, unknown_quantity: 0 },
	stores: [
		store('Lidl', { complete: true, cheapest: true, priced: 3, totals: [{ currency: 'PLN', total: 20 }] }),
		store('Carrefour', { complete: true, cheapest: true, priced: 3, totals: [{ currency: 'EUR', total: 9 }] }),
		store('Biedronka', { cheapest: true, priced: 2, missing: 1, missingItemIds: ['b'], totals: [{ currency: 'PLN', total: 12 }] })
	],
	staleAfterMonths: 12
};

describe('list estimate in the browser', () => {
	it('accepts only the estimate shape', () => {
		expect(readListEstimate(estimate)).toEqual(estimate);
		expect(readListEstimate({ lines: [], totals: [], missing: {} })).toEqual({ lines: [], totals: [], missing: {}, stores: [], staleAfterMonths: 12 });
		expect(readListEstimate({ error: 'forbidden' })).toBeNull();
		expect(readListEstimate(null)).toBeNull();
	});

	it('fetches the server estimate and stays quiet when it cannot', async () => {
		const fetcher = vi.fn(async (_path: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(estimate)));
		expect(await fetchListEstimate('list 1', { fetch: fetcher })).toEqual(estimate);
		expect(fetcher.mock.calls[0][0]).toBe('/api/shopping-hub/estimate?listId=list%201');
		expect(await fetchListEstimate('x', { fetch: async () => new Response('{"error":"forbidden"}', { status: 403 }) })).toBeNull();
		expect(await fetchListEstimate('x', { fetch: async () => { throw new TypeError('offline'); } })).toBeNull();
		expect(await fetchListEstimate('', { fetch: fetcher })).toBeNull();
		expect(fetcher).toHaveBeenCalledTimes(1);
	});

	it('marks as cheapest only complete stores the server marked cheapest', () => {
		expect(cheapestStores(estimate).map(entry => entry.storeName)).toEqual(['Lidl', 'Carrefour']);
		expect(cheapestStores(null)).toEqual([]);
	});

	it('names the entries a store cannot price', () => {
		expect(missingNames(estimate.stores[2], estimate)).toEqual(['Masło']);
		expect(missingNames(store('X', { missingItemIds: ['gone'] }), estimate)).toEqual([]);
	});

	it('explains entries without a cost', () => {
		const byId = estimateLinesById(estimate);
		expect(showsLineStatus(byId.get('a')!, estimate)).toBe(false);
		expect(showsLineStatus(byId.get('b')!, estimate)).toBe(true);
		expect(showsLineStatus(byId.get('c')!, estimate)).toBe(true);
		// A list without any known price shows no "no price" note on every entry.
		const unpriced = { ...estimate, lines: [line('b', 'Masło', 'no_price')] };
		expect(showsLineStatus(unpriced.lines[0], unpriced)).toBe(false);
		expect(showsLineStatus(line('d', 'Jajka', 'unknown_quantity'), unpriced)).toBe(true);
	});

	it('shows the unit price of the price used', () => {
		expect(lineUnitPrice(estimate.lines[0])).toEqual({ price: 3.99, unit: 'l', currency: 'PLN' });
		expect(lineUnitPrice(estimate.lines[1])).toBeNull();
	});
});
