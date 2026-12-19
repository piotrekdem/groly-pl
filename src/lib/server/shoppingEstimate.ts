// Cost estimate of a shopping list from the last known prices. Read-only: it
// stores nothing. Every query is limited to the requester and to owners who share
// their prices with the requester (loadSharingAccess); no ids of other users'
// products, prices or receipts leave the server.
import { db } from '#lib/db';
import { items, shoppingPriceObservations, shoppingProducts } from '#lib/db/schema';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { catalogNameKey } from '#lib/shoppingVoiceParser';
import { sumMoney } from '#lib/shoppingMoney';
import { isStalePrice, lineCost, parseListQuantity, priceRates, STALE_PRICE_MONTHS, type BaseQuantity } from '#lib/shoppingQuantity';
import { toSharedPrice, type SharedPriceDto } from '#lib/shoppingSharing';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { namesByProduct } from '#lib/server/shoppingProductNames';
import type { SharingAccess } from '#lib/server/shoppingSharingAccess';

export type EstimateStatus = 'priced' | 'no_price' | 'unit_mismatch' | 'unknown_quantity';

export type EstimatePrice = SharedPriceDto & { stale: boolean };

export type EstimateLine = {
	itemId: string;
	name: string;
	quantityInfo: string | null;
	status: EstimateStatus;
	/** The catalog product the price comes from; `approximate` for a fuzzy name match. */
	match: { productName: string | null; approximate: boolean; sourceUsername: string | null } | null;
	quantity: { amount: number; base: BaseQuantity['base']; unit: string | null } | null;
	/** The price used (or, without a cost, the latest one known): store and date included. */
	price: EstimatePrice | null;
	cost: number | null;
	currency: string | null;
};

export type EstimateTotal = { currency: string; total: number; priced: number; stale: number; oldestPriceAt: number; newestPriceAt: number };

export type ListEstimate = {
	lines: EstimateLine[];
	/** One entry per currency: PLN and EUR are never added together. */
	totals: EstimateTotal[];
	missing: { no_price: number; unit_mismatch: number; unknown_quantity: number };
	staleAfterMonths: number;
};

type Product = { id: string; userId: string; name: string; unit: string | null };
type Observation = typeof shoppingPriceObservations.$inferSelect;

const MAX_PRODUCTS = 5000;

/** Products of the requester and of owners sharing prices, indexed by every name they have. */
function loadCatalog(userId: string, access: SharingAccess) {
	const owners = [userId, ...access.owners('prices')];
	const products: Product[] = db.select({ id: shoppingProducts.id, userId: shoppingProducts.userId, name: shoppingProducts.name, unit: shoppingProducts.unit })
		.from(shoppingProducts).where(inArray(shoppingProducts.userId, owners))
		.orderBy(asc(shoppingProducts.name)).limit(MAX_PRODUCTS).all();
	const altNames = namesByProduct(db, owners, products.map(product => product.id));
	const byKey = new Map<string, Product[]>();
	for (const product of products) {
		const keys = new Set([product.name, ...(altNames.get(product.id) ?? []).map(row => row.name)].map(catalogNameKey).filter(Boolean));
		for (const key of keys) byKey.set(key, [...(byKey.get(key) ?? []), product]);
	}
	return { owners, products, byKey };
}

/**
 * Products an entry may mean: the same name (any language, word order and Polish
 * inflection ignored) in the own catalog, else in shared catalogs, else a careful
 * fuzzy match (same brand and package size rules as receipt matching).
 */
function candidatesFor(name: string, userId: string, catalog: ReturnType<typeof loadCatalog>): { products: Product[]; approximate: boolean } {
	const exact = catalog.byKey.get(catalogNameKey(name)) ?? [];
	const own = exact.filter(product => product.userId === userId);
	if (own.length) return { products: own, approximate: false };
	if (exact.length) return { products: exact, approximate: false };
	const ownCatalog = catalog.products.filter(product => product.userId === userId);
	const fuzzy = findMatchingShoppingProduct(ownCatalog, { name })
		?? findMatchingShoppingProduct(catalog.products.filter(product => product.userId !== userId), { name });
	return { products: fuzzy ? [fuzzy] : [], approximate: !!fuzzy };
}

/** Estimate of the unchecked entries of `listId` for `userId` (access already checked). */
export function estimateList(userId: string, listId: string, access: SharingAccess, now: number = Date.now()): ListEstimate {
	const entries = db.select({ id: items.id, name: items.name, quantityInfo: items.quantityInfo }).from(items)
		.where(and(eq(items.listId, listId), eq(items.isChecked, false)))
		.orderBy(asc(items.createdAt), asc(items.id)).all();
	const catalog = loadCatalog(userId, access);
	const matched = entries.map(entry => ({ entry, ...candidatesFor(entry.name, userId, catalog) }));
	const productIds = [...new Set(matched.flatMap(line => line.products.map(product => product.id)))];
	const observations: Observation[] = productIds.length ? db.select().from(shoppingPriceObservations)
		.where(and(inArray(shoppingPriceObservations.userId, catalog.owners), inArray(shoppingPriceObservations.productId, productIds)))
		.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all() : [];
	const byProduct = new Map<string, Observation[]>();
	for (const row of observations) byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);
	const productById = new Map(catalog.products.map(product => [product.id, product]));

	const username = (ownerId: string) => ownerId === userId ? null : access.usernameById.get(ownerId) ?? null;
	const nameFor = (product: Product) => product.userId === userId || access.allowsProductName(product.userId) ? product.name : null;
	const priceDto = (row: Observation): EstimatePrice => {
		const product = productById.get(row.productId)!;
		return { ...toSharedPrice(row, nameFor(product), username(row.userId)), stale: isStalePrice(row.purchasedAt, now) };
	};

	const lines: EstimateLine[] = matched.map(({ entry, products, approximate }) => {
		const quantity = parseListQuantity(entry.quantityInfo);
		const base: Omit<EstimateLine, 'status' | 'match' | 'price' | 'cost' | 'currency'> = {
			itemId: entry.id, name: entry.name, quantityInfo: entry.quantityInfo,
			quantity: quantity ? { amount: quantity.amount, base: quantity.base, unit: quantity.unit } : null
		};
		// Newest first across every product the entry may mean.
		const rows = products.flatMap(product => byProduct.get(product.id) ?? [])
			.sort((a, b) => b.purchasedAt - a.purchasedAt || b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
		if (!rows.length) return { ...base, status: 'no_price', match: null, price: null, cost: null, currency: null };
		const describe = (row: Observation) => {
			const product = productById.get(row.productId)!;
			return { productName: nameFor(product), approximate, sourceUsername: username(product.userId) };
		};
		if (!quantity) return { ...base, status: 'unknown_quantity', match: describe(rows[0]), price: priceDto(rows[0]), cost: null, currency: rows[0].currency };
		// The newest price that can price this quantity; a mass is never turned into pieces without a package size.
		for (const row of rows) {
			const cost = lineCost(quantity, priceRates({ price: row.price, quantity: row.quantity, unit: row.unit }, productById.get(row.productId)!));
			if (cost.status === 'priced') return { ...base, status: 'priced', match: describe(row), price: priceDto(row), cost: cost.cost, currency: row.currency };
		}
		return { ...base, status: 'unit_mismatch', match: describe(rows[0]), price: priceDto(rows[0]), cost: null, currency: rows[0].currency };
	});

	const byCurrency = new Map<string, EstimateLine[]>();
	for (const line of lines) if (line.status === 'priced' && line.currency) byCurrency.set(line.currency, [...(byCurrency.get(line.currency) ?? []), line]);
	const totals: EstimateTotal[] = [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, priced]) => ({
		currency,
		total: sumMoney(priced.map(line => line.cost!)),
		priced: priced.length,
		stale: priced.filter(line => line.price!.stale).length,
		oldestPriceAt: Math.min(...priced.map(line => line.price!.purchasedAt)),
		newestPriceAt: Math.max(...priced.map(line => line.price!.purchasedAt))
	}));
	const count = (status: EstimateStatus) => lines.filter(line => line.status === status).length;
	return {
		lines, totals,
		missing: { no_price: count('no_price'), unit_mismatch: count('unit_mismatch'), unknown_quantity: count('unknown_quantity') },
		staleAfterMonths: STALE_PRICE_MONTHS
	};
}
