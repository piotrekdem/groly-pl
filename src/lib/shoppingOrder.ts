// Display order of the product catalog and of a shopping list. Everything runs in the
// browser: names and category labels are compared in the interface language with
// Intl.Collator, and the order of the shop is learned from the order in which items
// are checked off, kept in localStorage (no table, no column, nothing sent anywhere).
import { normalizeProductText } from '#lib/productText';
import { categoryLabel } from '#lib/productCategory';

export type CatalogOrder = 'category' | 'alpha';
export type ShoppingListOrder = 'category' | 'alpha' | 'route';
export const CATALOG_ORDERS: readonly CatalogOrder[] = ['category', 'alpha'];
export const SHOPPING_LIST_ORDERS: readonly ShoppingListOrder[] = ['category', 'alpha', 'route'];

/** Checks further apart than this start a new shopping session. */
export const SESSION_GAP_MS = 2 * 60 * 60 * 1000;
/** The learned position follows a moving average over about this many sessions. */
export const ROUTE_WINDOW = 10;
const MAX_ROUTE_KEYS = 1000;
const MAX_SESSION_CHECKS = 300;

export function collatorFor(lang: string): Intl.Collator {
	return new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
}

export type OrderAccess<T> = {
	/** The name as shown (in the interface language). */
	name: (item: T) => string;
	/** Category key; null or 'default' when the item has none. */
	category?: (item: T) => string | null | undefined;
};

/** A–Z by the shown name in the interface language. */
export function sortAlphabetically<T>(items: readonly T[], lang: string, name: (item: T) => string): T[] {
	const collator = collatorFor(lang);
	return [...items].sort((a, b) => collator.compare(name(a), name(b)));
}

/**
 * Categories by their name in the interface language, items without a category last,
 * and A–Z inside every category.
 */
export function sortByCategory<T>(items: readonly T[], lang: string, access: Required<OrderAccess<T>>): T[] {
	const collator = collatorFor(lang);
	const keyOf = (item: T) => {
		const key = access.category(item);
		return key && key !== 'default' ? key : null;
	};
	const labels = new Map<string, string>();
	const label = (key: string) => labels.get(key) ?? labels.set(key, categoryLabel(key, lang)).get(key)!;
	return [...items].sort((a, b) => {
		const ka = keyOf(a);
		const kb = keyOf(b);
		if (ka !== kb) {
			if (ka === null) return 1;
			if (kb === null) return -1;
			const byLabel = collator.compare(label(ka), label(kb));
			if (byLabel) return byLabel;
			return ka < kb ? -1 : 1;
		}
		return collator.compare(access.name(a), access.name(b));
	});
}

export function sortCatalog<T>(items: readonly T[], order: CatalogOrder, lang: string, access: Required<OrderAccess<T>>): T[] {
	return order === 'alpha' ? sortAlphabetically(items, lang, access.name) : sortByCategory(items, lang, access);
}

// ---- Learning the order of the shop from the checking order ----

export type RouteCheck = { key: string; at: number };
export type RoutePosition = { avg: number; n: number };
export type RouteState = { session: RouteCheck[]; positions: Record<string, RoutePosition> };

export function emptyRoute(): RouteState {
	return { session: [], positions: {} };
}

/** The product id when known, otherwise the normalized product name. */
export function routeKey(item: { productId?: string | null; name: string }): string {
	return item.productId ? `id:${item.productId}` : `name:${normalizeProductText(item.name)}`;
}

/** Positions after folding a session in: index / (count - 1), from 0 to 1, as a moving average. */
function foldSession(positions: Record<string, RoutePosition>, session: RouteCheck[]): Record<string, RoutePosition> {
	if (session.length < 2) return positions;
	const next = { ...positions };
	session.forEach((check, index) => {
		const position = index / (session.length - 1);
		const known = next[check.key];
		const n = (known?.n ?? 0) + 1;
		const avg = known ? known.avg + (position - known.avg) / Math.min(n, ROUTE_WINDOW) : position;
		next[check.key] = { avg, n };
	});
	const keys = Object.keys(next);
	if (keys.length > MAX_ROUTE_KEYS) {
		for (const key of keys.sort((a, b) => next[a].n - next[b].n).slice(0, keys.length - MAX_ROUTE_KEYS)) delete next[key];
	}
	return next;
}

/** Closes the session once its last check is more than two hours old. */
export function settleRoute(state: RouteState, now: number): RouteState {
	const last = state.session.at(-1);
	if (!last || now - last.at <= SESSION_GAP_MS) return state;
	return { session: [], positions: foldSession(state.positions, state.session) };
}

/** An item was checked off: it joins the current session (once). */
export function recordCheck(state: RouteState, key: string, now: number): RouteState {
	const settled = settleRoute(state, now);
	if (settled.session.some(check => check.key === key)) return settled;
	const session = [...settled.session, { key, at: now }].slice(-MAX_SESSION_CHECKS);
	return { ...settled, session };
}

/** An item was unchecked again: its check leaves the current session. */
export function undoCheck(state: RouteState, key: string, now: number): RouteState {
	const settled = settleRoute(state, now);
	if (!settled.session.some(check => check.key === key)) return settled;
	return { ...settled, session: settled.session.filter(check => check.key !== key) };
}

/** Learned positions, counting the open session as if it ended now. */
export function learnedPositions(state: RouteState, now: number): Record<string, RoutePosition> {
	const settled = settleRoute(state, now);
	return foldSession(settled.positions, settled.session);
}

/** Learned position from 0 to 1 first; items never checked off last, A–Z. */
export function sortByRoute<T>(items: readonly T[], lang: string, name: (item: T) => string, key: (item: T) => string, positions: Record<string, RoutePosition>): T[] {
	const collator = collatorFor(lang);
	return [...items].sort((a, b) => {
		const pa = positions[key(a)]?.avg;
		const pb = positions[key(b)]?.avg;
		if (pa !== undefined && pb !== undefined && pa !== pb) return pa - pb;
		if (pa === undefined && pb !== undefined) return 1;
		if (pb === undefined && pa !== undefined) return -1;
		return collator.compare(name(a), name(b));
	});
}

export type ListAccess<T> = Required<OrderAccess<T>> & { key: (item: T) => string };

export function sortShoppingList<T>(items: readonly T[], order: ShoppingListOrder, lang: string, access: ListAccess<T>, positions: Record<string, RoutePosition> = {}): T[] {
	if (order === 'alpha') return sortAlphabetically(items, lang, access.name);
	if (order === 'route') return sortByRoute(items, lang, access.name, access.key, positions);
	return sortByCategory(items, lang, access);
}

// ---- localStorage: one choice for the catalog, one for shopping lists, and the learned route ----

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
const storage = (): Storage | null => {
	try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};
const scoped = (base: string, userId: string | null | undefined) => userId ? `${base}:${userId}` : base;
export const CATALOG_ORDER_KEY = 'groly_catalog_order';
export const SHOPPING_LIST_ORDER_KEY = 'groly_shopping_list_order';
export const ROUTE_KEY = 'groly_shopping_route';

function readChoice<T extends string>(base: string, allowed: readonly T[], fallback: T, userId?: string | null, store = storage()): T {
	try {
		const value = store?.getItem(scoped(base, userId));
		return allowed.includes(value as T) ? value as T : fallback;
	} catch { return fallback; }
}
function writeChoice(base: string, value: string, userId?: string | null, store = storage()): void {
	try { store?.setItem(scoped(base, userId), value); } catch { /* The choice then lasts until the page closes. */ }
}

export const readCatalogOrder = (userId?: string | null, store = storage()) => readChoice(CATALOG_ORDER_KEY, CATALOG_ORDERS, 'category', userId, store);
export const saveCatalogOrder = (order: CatalogOrder, userId?: string | null, store = storage()) => writeChoice(CATALOG_ORDER_KEY, order, userId, store);
export const readShoppingListOrder = (userId?: string | null, store = storage()) => readChoice(SHOPPING_LIST_ORDER_KEY, SHOPPING_LIST_ORDERS, 'category', userId, store);
export const saveShoppingListOrder = (order: ShoppingListOrder, userId?: string | null, store = storage()) => writeChoice(SHOPPING_LIST_ORDER_KEY, order, userId, store);

export function readRoute(userId?: string | null, store = storage()): RouteState {
	try {
		const raw = store?.getItem(scoped(ROUTE_KEY, userId));
		if (!raw) return emptyRoute();
		const value = JSON.parse(raw) as Partial<RouteState>;
		const session = Array.isArray(value.session)
			? value.session.filter((check): check is RouteCheck => typeof check?.key === 'string' && Number.isFinite(check?.at))
			: [];
		const positions: Record<string, RoutePosition> = {};
		for (const [key, position] of Object.entries(value.positions ?? {})) {
			if (Number.isFinite(position?.avg) && Number.isFinite(position?.n) && position.n > 0) positions[key] = { avg: Math.min(1, Math.max(0, position.avg)), n: position.n };
		}
		return { session, positions };
	} catch { return emptyRoute(); }
}

export function saveRoute(state: RouteState, userId?: string | null, store = storage()): void {
	try { store?.setItem(scoped(ROUTE_KEY, userId), JSON.stringify(state)); } catch { /* Learning resumes on the next check. */ }
}
