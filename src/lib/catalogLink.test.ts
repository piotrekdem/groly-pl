import { describe, expect, it, vi } from 'vitest';
import { checkCatalogName, linkCatalogEntry } from './catalogLink';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('catalog link client', () => {
	it('reads the three catalog states', async () => {
		const exact = vi.fn(async (_path: string | URL | Request, _init?: RequestInit) => json({ state: 'exact', product: { id: 'p1', name: 'Mleko' } }));
		expect(await checkCatalogName(' Mleko ', { fetch: exact, online: () => true })).toEqual({ state: 'exact', product: { id: 'p1', name: 'Mleko' } });
		expect(exact.mock.calls[0][0]).toBe('/api/shopping-hub/catalog-link?name=Mleko');
		const similar = async () => json({ state: 'similar', candidates: [{ id: 'p2', name: 'Mleko kokosowe' }, { bad: true }] });
		expect(await checkCatalogName('Mleko', { fetch: similar, online: () => true })).toEqual({ state: 'similar', candidates: [{ id: 'p2', name: 'Mleko kokosowe' }] });
		expect(await checkCatalogName('Mleko', { fetch: async () => json({ state: 'none' }), online: () => true })).toEqual({ state: 'none' });
	});

	it('posts the decision with the app language and the quantity', async () => {
		const fetcher = vi.fn(async (_path: string | URL | Request, _init?: RequestInit) => json({ state: 'created', created: true, product: { id: 'p3', name: 'Mleko' } }, 201));
		const result = await linkCatalogEntry({ name: 'Mleko', quantityInfo: ' 2 l ', locale: 'pl', decision: 'auto' }, { fetch: fetcher, online: () => true });
		expect(result).toMatchObject({ state: 'created', product: { id: 'p3' } });
		const init = fetcher.mock.calls[0][1]!;
		expect(init.method).toBe('POST');
		expect(JSON.parse(String(init.body))).toEqual({ name: 'Mleko', quantityInfo: '2 l', locale: 'pl', decision: 'auto' });
		await linkCatalogEntry({ name: 'Mleko', locale: 'it', decision: 'new' }, { fetch: fetcher, online: () => true });
		expect(JSON.parse(String(fetcher.mock.calls[1][1]!.body))).toEqual({ name: 'Mleko', quantityInfo: null, decision: 'new' });
	});

	it('stays silent offline, on errors and on slow answers', async () => {
		const fetcher = vi.fn(async () => json({ state: 'none' }));
		expect(await checkCatalogName('Mleko', { fetch: fetcher, online: () => false })).toBeNull();
		expect(await linkCatalogEntry({ name: 'Mleko', decision: 'auto' }, { fetch: fetcher, online: () => false })).toBeNull();
		expect(fetcher).not.toHaveBeenCalled();
		expect(await checkCatalogName('Mleko', { fetch: async () => { throw new TypeError('Failed to fetch'); }, online: () => true })).toBeNull();
		expect(await linkCatalogEntry({ name: 'Mleko', decision: 'auto' }, { fetch: async () => json({ error: 'unauthorized' }, 401), online: () => true })).toBeNull();
		const slow = (_path: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) =>
			init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
		expect(await checkCatalogName('Mleko', { fetch: slow, online: () => true, timeoutMs: 10 })).toBeNull();
		expect(await checkCatalogName('   ', { fetch: fetcher, online: () => true })).toBeNull();
	});
});
