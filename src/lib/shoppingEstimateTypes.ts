// Shape of GET /api/shopping-hub/estimate, shared by the server and the browser.
import type { SharedPriceDto } from '#lib/shoppingSharing';
import type { BaseQuantity } from '#lib/shoppingQuantity';

export type EstimateStatus = 'priced' | 'no_price' | 'unit_mismatch' | 'unknown_quantity';

export type EstimatePrice = SharedPriceDto & { stale: boolean };

export type EstimateLine = {
	itemId: string;
	name: string;
	quantityInfo: string | null;
	status: EstimateStatus;
	/** The catalog product the price comes from; `approximate` for a fuzzy name match. */
	match: {
		productName: string | null; approximate: boolean; sourceUsername: string | null;
		/** Names of a product of the same name, for showing the entry in the viewer's language. */
		names?: { name: string; nameLocale: string | null; names: { locale: string; name: string }[] };
		/** The product's category key (src/lib/categories.ts). */
		category?: string;
	} | null;
	quantity: { amount: number; base: BaseQuantity['base']; unit: string | null } | null;
	/** The price used (or, without a cost, the latest one known): store and date included. */
	price: EstimatePrice | null;
	cost: number | null;
	currency: string | null;
};

export type EstimateTotal = { currency: string; total: number; priced: number; stale: number; oldestPriceAt: number; newestPriceAt: number };

export type StoreEstimate = {
	/** Store name as most recently written ("E.Leclerc" and "E. LECLERC" are one store). */
	storeName: string;
	/** Sums per currency of the entries this store has a price for; PLN and EUR stay apart. */
	totals: Array<{ currency: string; total: number }>;
	/** Entries priced from this store's history, and entries without a usable price there. */
	priced: number;
	missing: number;
	/** Entries of the list without a price in this store, in list order. */
	missingItemIds: string[];
	/** Every entry priced, in one currency: only such stores can be compared as a whole basket. */
	complete: boolean;
	/** The lowest complete basket in its currency. */
	cheapest: boolean;
	stale: number;
	oldestPriceAt: number;
	newestPriceAt: number;
};

export type ListEstimate = {
	lines: EstimateLine[];
	/** One entry per currency: PLN and EUR are never added together. */
	totals: EstimateTotal[];
	missing: { no_price: number; unit_mismatch: number; unknown_quantity: number };
	/** The list's cost store by store, complete baskets first (cheapest first), then partial ones. */
	stores: StoreEstimate[];
	staleAfterMonths: number;
};
