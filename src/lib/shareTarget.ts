// "Share to Groly" (Web Share Target, packet 4.3). A shop app on the phone shares a
// file (PDF, .eml, .html, JPEG/PNG) or text; the service worker keeps it for a few
// minutes in the browser's own Cache Storage and opens /zakupy-ceny, which shows the
// usual editable receipt preview. Everything stays on the device until the user scans:
// - files are checked by their signature and the 8 MB limit before they are kept;
// - shared text is only read as receipt lines; addresses in it are removed, never opened;
// - a share is tied to the signed-in account and deleted once read.
// Used by the service worker and the page (pure code plus the Cache API).
import { MAX_RECEIPT_FILE_BYTES, receiptFileKind, type ReceiptFileKind } from './receipts/fileKind';

export const SHARE_PATH = '/udostepnij';
export const SHARE_CACHE = 'groly-share';
/** Files kept from one share. */
export const MAX_SHARED_FILES = 10;
/** Shared text kept, in characters. */
export const MAX_SHARED_TEXT = 100_000;
/** A share not opened within this time is dropped. */
export const SHARE_TTL_MS = 30 * 60 * 1000;

export type SharedFile = { name: string; type: string; kind: ReceiptFileKind; size: number };
export type ShareManifest = {
	id: string;
	userId: string | null;
	createdAt: number;
	files: SharedFile[];
	/** Files left out: wrong type (signature) or over 8 MB. */
	rejected: Array<{ name: string; reason: 'too_large' | 'unsupported' }>;
	text: string | null;
};
export type ShareTarget = { kind: 'receipt' } | { kind: 'recipe'; url: string } | { kind: 'empty' };

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/giu;
const AMOUNT_LINE = /(?<!\d)\d+[.,]\d{2}(?!\d)/u;
const RECEIPT_WORDS = /\b(?:TICKET|E-?TICKET|PARAGON|E-?PARAGON|RECEIPT|KASSENBON|BON|BELEG|RECU|REÇU|FACTURE|RACHUNEK|CAISSE|KASA|LECLERC|INTERMARCH[EÉ]|CARREFOUR|AUCHAN|LIDL|ALDI|BIEDRONKA|ŻABKA|ZABKA|REWE|EDEKA|KAUFLAND|TESCO|NETTO|MONOPRIX|CASINO|SPAR)\b/iu;

/** Shared text as receipt lines: addresses removed (never opened), empty lines dropped. */
export function sharedReceiptLines(text: string | null | undefined): string[] {
	return (text ?? '').slice(0, MAX_SHARED_TEXT).split(/\r?\n/u)
		.map(line => line.replace(URL_PATTERN, ' ').replace(/\s+$/u, ''))
		.filter(line => /\S/u.test(line));
}

/**
 * Where a share goes. Files and receipt-like text open the receipt preview; a lone
 * web address (a recipe page shared from the browser) keeps going to the recipe
 * import, as before this packet.
 */
export function classifyShare(share: { files: number; text: string | null; url: string | null }): ShareTarget {
	if (share.files > 0) return { kind: 'receipt' };
	const text = (share.text ?? '').trim();
	const lines = sharedReceiptLines(text);
	if (lines.filter(line => AMOUNT_LINE.test(line)).length >= 2 || RECEIPT_WORDS.test(text.replace(URL_PATTERN, ' '))) return { kind: 'receipt' };
	const url = share.url?.trim() || text.match(URL_PATTERN)?.[0] || null;
	if (url && /^https?:\/\//iu.test(url)) return { kind: 'recipe', url };
	return lines.length ? { kind: 'receipt' } : { kind: 'empty' };
}

const key = (id: string, part: string) => `${SHARE_PATH}/${encodeURIComponent(id)}/${part}`;

/** Keeps the accepted files and text of one share; returns its manifest. */
export async function storeShare(cache: Cache, input: { id: string; userId: string | null; files: File[]; text: string | null; now?: number }): Promise<ShareManifest> {
	const manifest: ShareManifest = { id: input.id, userId: input.userId, createdAt: input.now ?? Date.now(), files: [], rejected: [], text: null };
	for (const file of input.files.slice(0, MAX_SHARED_FILES)) {
		if (file.size > MAX_RECEIPT_FILE_BYTES) { manifest.rejected.push({ name: file.name, reason: 'too_large' }); continue; }
		const bytes = new Uint8Array(await file.arrayBuffer());
		const kind = receiptFileKind(bytes);
		if (!kind) { manifest.rejected.push({ name: file.name, reason: 'unsupported' }); continue; }
		await cache.put(key(input.id, `file-${manifest.files.length}`), new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
		manifest.files.push({ name: file.name.slice(0, 200) || `receipt-${manifest.files.length + 1}`, type: file.type, kind, size: bytes.length });
	}
	const lines = sharedReceiptLines(input.text);
	manifest.text = lines.length ? lines.join('\n') : null;
	await cache.put(key(input.id, 'manifest'), new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } }));
	return manifest;
}

/**
 * Reads a share for the signed-in account and deletes it; null when it is missing,
 * expired or belongs to another account.
 */
export async function takeShare(cache: Cache, id: string, userId: string | null, now = Date.now()): Promise<{ manifest: ShareManifest; files: File[] } | null> {
	const stored = await cache.match(key(id, 'manifest'));
	if (!stored) return null;
	let manifest: ShareManifest;
	try { manifest = await stored.json() as ShareManifest; } catch { await deleteShare(cache, id); return null; }
	const usable = manifest.id === id && manifest.userId === userId && now - manifest.createdAt <= SHARE_TTL_MS;
	const files: File[] = [];
	if (usable) {
		for (const [index, entry] of manifest.files.entries()) {
			const response = await cache.match(key(id, `file-${index}`));
			if (!response) continue;
			const bytes = new Uint8Array(await response.arrayBuffer());
			// Checked again: the cache is browser storage, not trusted input.
			if (bytes.length > MAX_RECEIPT_FILE_BYTES || receiptFileKind(bytes) !== entry.kind) continue;
			files.push(new File([bytes], entry.name, { type: entry.type }));
		}
	}
	await deleteShare(cache, id, manifest.files.length);
	return usable ? { manifest, files } : null;
}

export async function deleteShare(cache: Cache, id: string, files = MAX_SHARED_FILES) {
	await cache.delete(key(id, 'manifest'));
	for (let index = 0; index < Math.max(files, MAX_SHARED_FILES); index++) await cache.delete(key(id, `file-${index}`));
}

/** Drops shares older than the time limit (opened or not). */
export async function pruneShares(cache: Cache, now = Date.now()) {
	for (const request of await cache.keys()) {
		if (!request.url.endsWith('/manifest')) continue;
		const manifest = await (await cache.match(request))?.json().catch(() => null) as ShareManifest | null;
		if (!manifest || now - manifest.createdAt > SHARE_TTL_MS) await deleteShare(cache, manifest?.id ?? decodeURIComponent(request.url.split('/').slice(-2, -1)[0]), manifest?.files.length);
	}
}
