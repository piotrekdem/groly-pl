// Packet 4.3: "Share to Groly" (Web Share Target).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_RECEIPT_FILE_BYTES, receiptFileKind } from './receipts/fileKind';
import { SHARE_PATH, SHARE_TTL_MS, classifyShare, pruneShares, sharedReceiptLines, storeShare, takeShare } from './shareTarget';

/** Cache Storage stand-in: keys resolved like a page would resolve them. */
function memoryCache(): Cache & { size: () => number } {
	const store = new Map<string, Response>();
	const href = (key: RequestInfo | URL) => new URL(typeof key === 'string' ? key : key instanceof URL ? key.href : key.url, 'https://groly.test').href;
	return {
		async put(key: RequestInfo | URL, response: Response) { store.set(href(key), response.clone()); },
		async match(key: RequestInfo | URL) { return store.get(href(key))?.clone(); },
		async delete(key: RequestInfo | URL) { return store.delete(href(key)); },
		async keys() { return [...store.keys()].map(url => new Request(url)); },
		size: () => store.size
	} as unknown as Cache & { size: () => number };
}

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`receipts/fixtures/${name}`, import.meta.url)));
const file = (bytes: Uint8Array<ArrayBuffer>, name: string, type = '') => new File([bytes], name, { type });

afterEach(() => vi.restoreAllMocks());

describe('where a share goes', () => {
	it('opens the receipt preview for files and receipt text, the recipe import for a lone address', () => {
		expect(classifyShare({ files: 1, text: null, url: null })).toEqual({ kind: 'receipt' });
		expect(classifyShare({ files: 0, text: 'LAIT 1,15\nPAIN 1,79\nTOTAL 2,94', url: null })).toEqual({ kind: 'receipt' });
		expect(classifyShare({ files: 0, text: 'Votre ticket E.Leclerc : https://ticket.example.invalid/t/abc', url: null })).toEqual({ kind: 'receipt' });
		expect(classifyShare({ files: 0, text: 'https://recipes.example.invalid/pierogi', url: null })).toEqual({ kind: 'recipe', url: 'https://recipes.example.invalid/pierogi' });
		expect(classifyShare({ files: 0, text: 'Pierogi ruskie', url: 'https://recipes.example.invalid/pierogi' })).toEqual({ kind: 'recipe', url: 'https://recipes.example.invalid/pierogi' });
		expect(classifyShare({ files: 0, text: '  ', url: null })).toEqual({ kind: 'empty' });
		expect(classifyShare({ files: 0, text: 'javascript:alert(1)', url: 'javascript:alert(1)' })).toEqual({ kind: 'receipt' });
	});

	it('removes web addresses from shared receipt text instead of opening them', () => {
		expect(sharedReceiptLines('E.Leclerc\nVoir : https://ticket.example.invalid/t/abc?x=1\n\nLAIT 1,15 €')).toEqual(['E.Leclerc', 'Voir :', 'LAIT 1,15 €']);
	});
});

describe('keeping a share on the device', () => {
	it('keeps files by signature, refuses other types and files over 8 MB', async () => {
		const cache = memoryCache();
		const big = new Uint8Array(MAX_RECEIPT_FILE_BYTES + 1);
		big.set(fixture('leclerc-e-ticket.pdf').subarray(0, 8));
		const manifest = await storeShare(cache, {
			id: 'share-1', userId: 'alice',
			files: [
				file(fixture('leclerc-e-ticket.pdf'), 'ticket.bin'),
				file(fixture('intermarche-e-mail.eml'), 'ticket.eml', 'message/rfc822'),
				file(fixture('intermarche-e-mail.html'), 'ticket.pdf', 'application/pdf'),
				file(new TextEncoder().encode('#!/bin/sh\nrm -rf /'), 'run.sh'),
				file(big, 'huge.pdf', 'application/pdf')
			],
			text: 'Ticket\nhttps://ticket.example.invalid/x'
		});
		expect(manifest.files.map(entry => [entry.name, entry.kind])).toEqual([['ticket.bin', 'pdf'], ['ticket.eml', 'email'], ['ticket.pdf', 'html']]);
		expect(manifest.rejected).toEqual([{ name: 'run.sh', reason: 'unsupported' }, { name: 'huge.pdf', reason: 'too_large' }]);
		expect(manifest.text).toBe('Ticket');
	});

	it('hands the share once, to the same account, and deletes it', async () => {
		const cache = memoryCache();
		await storeShare(cache, { id: 'share-2', userId: 'alice', files: [file(fixture('leclerc-e-ticket.pdf'), 'ticket.pdf')], text: null, now: 1000 });
		expect(await takeShare(cache, 'share-2', 'bob', 2000)).toBeNull();
		expect(cache.size()).toBe(0);

		await storeShare(cache, { id: 'share-3', userId: 'alice', files: [file(fixture('leclerc-e-ticket.pdf'), 'ticket.pdf', 'application/pdf')], text: null, now: 1000 });
		const taken = await takeShare(cache, 'share-3', 'alice', 2000);
		expect(taken?.files).toHaveLength(1);
		expect(receiptFileKind(new Uint8Array(await taken!.files[0].arrayBuffer()))).toBe('pdf');
		expect(await takeShare(cache, 'share-3', 'alice', 2000)).toBeNull();
		expect(cache.size()).toBe(0);
	});

	it('drops expired shares and files changed in storage', async () => {
		const cache = memoryCache();
		await storeShare(cache, { id: 'old', userId: 'alice', files: [], text: 'LAIT 1,15\nPAIN 1,79', now: 0 });
		expect(await takeShare(cache, 'old', 'alice', SHARE_TTL_MS + 1)).toBeNull();
		await storeShare(cache, { id: 'stale', userId: 'alice', files: [], text: 'x 1,00\ny 2,00', now: 0 });
		await pruneShares(cache, SHARE_TTL_MS + 1);
		expect(cache.size()).toBe(0);

		await storeShare(cache, { id: 'swapped', userId: 'alice', files: [file(fixture('leclerc-e-ticket.pdf'), 'a.pdf')], text: null, now: 0 });
		await cache.put(`${SHARE_PATH}/swapped/file-0`, new Response('not a pdf any more'));
		expect((await takeShare(cache, 'swapped', 'alice', 1))?.files).toEqual([]);
	});

	it('opens nothing on the network', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const cache = memoryCache();
		await storeShare(cache, { id: 'net', userId: null, files: [file(fixture('intermarche-e-mail.html'), 'a.html')], text: 'https://tracker.example.invalid/pixel.gif\nLAIT 1,15', now: 0 });
		await takeShare(cache, 'net', null, 1);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('installed app', () => {
	it('declares one share target for receipt files, text and recipe addresses in every manifest', () => {
		for (const name of ['manifest', 'manifest-dark', 'manifest-light']) {
			const manifest = JSON.parse(readFileSync(`static/${name}.webmanifest`, 'utf8'));
			expect(manifest.share_target).toMatchObject({ action: SHARE_PATH, method: 'POST', enctype: 'multipart/form-data', params: { title: 'title', text: 'text', url: 'url' } });
			expect(manifest.share_target.params.files[0].accept).toEqual(expect.arrayContaining(['application/pdf', 'message/rfc822', '.eml', 'text/html', '.html', 'image/jpeg', 'image/png']));
		}
	});

	it('answers the shared POST in the service worker', () => {
		const source = readFileSync('src/service-worker/service-worker.ts', 'utf8');
		expect(source).toContain("url.pathname === SHARE_PATH && request.method === 'POST'");
		expect(source).toContain('storeShare(cache, { id, userId: await account');
	});
});
