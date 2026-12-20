// The tabs of the shopping hub page, in their order: receipts first (open on the
// receipts at once), the shopping-list estimate in its own tab, then the products.
export type HubTab = 'overview' | 'estimate' | 'products';

export const HUB_TABS: ReadonlyArray<{ id: HubTab; label: 'shopping_hub_receipts' | 'shopping_hub_tab_estimate' | 'shopping_hub_products' }> = [
	{ id: 'overview', label: 'shopping_hub_receipts' },
	{ id: 'estimate', label: 'shopping_hub_tab_estimate' },
	{ id: 'products', label: 'shopping_hub_products' }
];
