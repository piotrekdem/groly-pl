// Client side of linking shopping-list entries to the user's own product catalog
// (/api/shopping-hub/catalog-link). Everything here is best effort: it never
// throws, gives up quickly and stays silent when the device is offline, so the
// local (IndexedDB) list entry is never blocked or delayed by the catalog.
import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';

export type CatalogCandidate = { id: string; name: string };
export type CatalogCheck =
	| { state: 'exact'; product: CatalogCandidate }
	| { state: 'similar'; candidates: CatalogCandidate[] }
	| { state: 'none' };
export type CatalogDecision = 'auto' | 'new' | { productId: string };
export type CatalogLinkResult =
	| { state: 'linked'; product: CatalogCandidate; created: false }
	| { state: 'created'; product: CatalogCandidate; created: true }
	| { state: 'similar'; candidates: CatalogCandidate[]; created: false };

export type CatalogLinkOptions = {
	fetch?: typeof fetch;
	/** False when the browser reports no connection; defaults to navigator.onLine. */
	online?: () => boolean;
	timeoutMs?: number;
	signal?: AbortSignal;
};

export const CATALOG_CHECK_TIMEOUT_MS = 1500;
export const CATALOG_LINK_TIMEOUT_MS = 8000;
const ENDPOINT = '/api/shopping-hub/catalog-link';

const isCandidate = (value: unknown): value is CatalogCandidate =>
	!!value && typeof value === 'object' && typeof (value as CatalogCandidate).id === 'string' && typeof (value as CatalogCandidate).name === 'string';

function readCheck(value: unknown): CatalogCheck | null {
	if (!value || typeof value !== 'object') return null;
	const body = value as { state?: unknown; product?: unknown; candidates?: unknown };
	if (body.state === 'none') return { state: 'none' };
	if (body.state === 'exact' && isCandidate(body.product)) return { state: 'exact', product: { id: body.product.id, name: body.product.name } };
	if (body.state === 'similar' && Array.isArray(body.candidates)) {
		const candidates = body.candidates.filter(isCandidate).map(item => ({ id: item.id, name: item.name }));
		return candidates.length ? { state: 'similar', candidates } : { state: 'none' };
	}
	return null;
}

function isOnline(options: CatalogLinkOptions): boolean {
	if (options.online) return options.online();
	return typeof navigator === 'undefined' || navigator.onLine !== false;
}

async function request(path: string, init: RequestInit, options: CatalogLinkOptions, timeoutMs: number): Promise<unknown> {
	if (!isOnline(options)) return null;
	const controller = new AbortController();
	const abort = () => controller.abort();
	options.signal?.addEventListener('abort', abort, { once: true });
	const timer = setTimeout(abort, options.timeoutMs ?? timeoutMs);
	try {
		const response = await (options.fetch ?? fetch)(path, { ...init, cache: 'no-store', signal: controller.signal });
		if (!response.ok) return null;
		return await response.json();
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener('abort', abort);
	}
}

/** How a list name relates to the user's catalog; null when unknown (offline, slow, error). */
export async function checkCatalogName(name: string, options: CatalogLinkOptions = {}): Promise<CatalogCheck | null> {
	const clean = name.trim();
	if (!clean) return null;
	return readCheck(await request(`${ENDPOINT}?name=${encodeURIComponent(clean)}`, { method: 'GET' }, options, CATALOG_CHECK_TIMEOUT_MS));
}

/**
 * Links an entry that is already on the list to its catalog product, creating a
 * permanent product when the catalog has nothing alike. Null when it could not be done.
 */
export async function linkCatalogEntry(
	entry: { name: string; quantityInfo?: string | null; locale?: string | null; decision: CatalogDecision },
	options: CatalogLinkOptions = {}
): Promise<CatalogLinkResult | null> {
	const name = entry.name.trim();
	if (!name) return null;
	const locale = (PRODUCT_NAME_LOCALES as readonly string[]).includes(entry.locale ?? '') ? entry.locale as ProductNameLocale : undefined;
	const body = { name, quantityInfo: entry.quantityInfo?.trim() || null, ...(locale ? { locale } : {}), decision: entry.decision };
	const result = await request(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, options, CATALOG_LINK_TIMEOUT_MS);
	if (!result || typeof result !== 'object') return null;
	const state = (result as { state?: unknown }).state;
	if ((state === 'linked' || state === 'created') && isCandidate((result as { product?: unknown }).product)) return result as CatalogLinkResult;
	if (state === 'similar') return result as CatalogLinkResult;
	return null;
}
