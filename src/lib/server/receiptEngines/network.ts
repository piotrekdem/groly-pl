import { lookup } from 'node:dns/promises';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { dottedIpv4, ipv4Octets, ipv6Bytes, normalizeIp } from '#lib/server/ipAddress';
import { pinnedLookup } from '#lib/server/publicNetwork';

/**
 * Network policy for the receipt engines (Azure, OpenAI-compatible services). Unlike
 * the recipe import, a home network address is allowed on purpose (Ollama on a NAS),
 * but cloud metadata, link-local and odd address spellings never are, redirects are
 * refused and the checked DNS answer is pinned to the connection. The policy runs on
 * save, on test and on every request, because DNS answers change.
 */

export type AddressClass = 'blocked' | 'loopback' | 'private' | 'public';
export type ResolvedAddress = { address: string; family: number };
export type EngineResolver = (hostname: string) => Promise<ResolvedAddress[]>;
export type EnginePolicy = { allowLoopback: boolean; resolve?: EngineResolver };
export type EngineTarget = { url: URL; addresses: ResolvedAddress[]; scope: 'loopback' | 'private' | 'public' };

export type EngineNetworkCode = 'url_invalid' | 'credentials_in_url' | 'odd_address' | 'blocked_address' | 'loopback_not_allowed'
	| 'http_needs_private' | 'dns_failed' | 'connect_timeout' | 'connect_failed' | 'timeout' | 'aborted' | 'redirect_refused'
	| 'response_too_large' | 'not_json' | 'operation_host_mismatch';

/** Carries a code only: never a URL with a query, a header or a key. */
export class EngineNetworkError extends Error {
	constructor(readonly code: EngineNetworkCode) {
		super(`receipt engine network: ${code}`);
		this.name = 'EngineNetworkError';
	}
}

export const CONNECT_TIMEOUT_MS = 5_000;
export const TOTAL_TIMEOUT_MS = 120_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const defaultResolver: EngineResolver = async hostname => lookup(hostname, { all: true, verbatim: true });
let currentResolver: EngineResolver = defaultResolver;

/** Tests only: answers DNS without the network. `null` restores the system resolver. */
export function setEngineResolver(resolver: EngineResolver | null): void {
	currentResolver = resolver ?? defaultResolver;
}

function classifyIpv4([a, b, c, d]: number[]): AddressClass {
	if (a === 0 || (a === 169 && b === 254) || a >= 224) return 'blocked';
	if (a === 100 && b === 100 && c === 100 && d === 200) return 'blocked';
	if (a === 127) return 'loopback';
	if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private';
	return 'public';
}

/** The class of one IP address; anything unparseable is blocked. */
export function classifyAddress(rawAddress: string): AddressClass {
	const address = normalizeIp(rawAddress);
	const dotted = dottedIpv4(address);
	if (dotted) {
		const octets = ipv4Octets(dotted);
		return octets ? classifyIpv4(octets) : 'blocked';
	}
	const bytes = ipv6Bytes(address);
	if (!bytes) return 'blocked';
	const zeros = (from: number, to: number) => bytes.slice(from, to).every(byte => byte === 0);
	if (zeros(0, 16)) return 'blocked';
	if (zeros(0, 15) && bytes[15] === 1) return 'loopback';
	if (bytes[0] === 0xff) return 'blocked';
	if (bytes[0] === 0xfe && (bytes[1] & 0x80) === 0x80) return 'blocked';
	// IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96) and NAT64 (64:ff9b::/96) carry an IPv4 address
	if ((zeros(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) || zeros(0, 12)
		|| (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zeros(4, 12))) {
		return classifyIpv4(bytes.slice(12, 16));
	}
	if (bytes[0] === 0x20 && bytes[1] === 0x02) return classifyIpv4(bytes.slice(2, 6));
	if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0) return 'blocked';
	if (bytes[0] === 0xfd && bytes[1] === 0 && bytes[2] === 0x0e && bytes[3] === 0xc2 && zeros(4, 14) && bytes[14] === 0x02 && bytes[15] === 0x54) return 'blocked';
	if ((bytes[0] & 0xfe) === 0xfc) return 'private';
	return 'public';
}

/** The host exactly as written in the URL text, before the URL parser rewrote it. */
function writtenHost(raw: string): string | null {
	return raw.trim().match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/i)?.[1]?.toLowerCase() ?? null;
}

/** The URL syntax part of the policy (no DNS): scheme, credentials, odd address spellings. */
export function parseEngineUrl(raw: string): URL {
	let url: URL;
	try { url = new URL(raw.trim()); } catch { throw new EngineNetworkError('url_invalid'); }
	if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new EngineNetworkError('url_invalid');
	if (url.username || url.password) throw new EngineNetworkError('credentials_in_url');
	if (url.hash || !url.hostname) throw new EngineNetworkError('url_invalid');
	// 2130706433, 0x7f.1, 0177.0.0.1 and 127.1 all become 127.0.0.1 in the parser
	const written = writtenHost(raw);
	if (isIP(url.hostname) === 4 && written !== url.hostname) throw new EngineNetworkError('odd_address');
	if (isIP(url.hostname) === 0 && /^[\d.]+$|^0x/iu.test(url.hostname)) throw new EngineNetworkError('odd_address');
	return url;
}

/**
 * Checks an engine address and resolves it once: `https:` anywhere allowed, `http:`
 * only inside the home network, loopback only when the admin allowed it.
 */
export async function resolveEngineTarget(raw: string, policy: EnginePolicy): Promise<EngineTarget> {
	const url = parseEngineUrl(raw);
	const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	let addresses: ResolvedAddress[];
	if (host === 'localhost' || host.endsWith('.localhost')) {
		if (!policy.allowLoopback) throw new EngineNetworkError('loopback_not_allowed');
		addresses = [{ address: '127.0.0.1', family: 4 }];
	} else if (isIP(host)) {
		addresses = [{ address: host, family: isIP(host) }];
	} else {
		try { addresses = await (policy.resolve ?? currentResolver)(host); } catch { throw new EngineNetworkError('dns_failed'); }
		if (!addresses.length) throw new EngineNetworkError('dns_failed');
	}
	const classes = addresses.map(entry => classifyAddress(entry.address));
	if (classes.includes('blocked')) throw new EngineNetworkError('blocked_address');
	if (classes.includes('loopback') && !policy.allowLoopback) throw new EngineNetworkError('loopback_not_allowed');
	if (url.protocol === 'http:' && classes.includes('public')) throw new EngineNetworkError('http_needs_private');
	const scope = classes.every(entry => entry === 'loopback') ? 'loopback' : classes.includes('public') ? 'public' : 'private';
	return { url, addresses, scope };
}

/** Azure answers with a polling address: it must stay on the configured host and port. */
export function sameEngineOrigin(candidate: string, endpoint: string): URL {
	let url: URL, base: URL;
	try { url = new URL(candidate); base = new URL(endpoint); } catch { throw new EngineNetworkError('operation_host_mismatch'); }
	if (url.username || url.password || url.protocol !== base.protocol || url.hostname !== base.hostname || url.port !== base.port) {
		throw new EngineNetworkError('operation_host_mismatch');
	}
	return url;
}

export type EngineRequest = {
	method?: 'GET' | 'POST';
	headers?: Record<string, string>;
	/** Sent as JSON. */
	json?: unknown;
	/** Sent as is, with `contentType`. */
	body?: Buffer;
	contentType?: string;
	signal?: AbortSignal;
	connectTimeoutMs?: number;
	totalTimeoutMs?: number;
	maxBytes?: number;
	/**
	 * A successful `text/event-stream` answer is handed over chunk by chunk as it
	 * comes (the size limit still applies) and the response carries no JSON.
	 */
	onChunk?: (chunk: Buffer) => void;
};

export type EngineResponse = {
	status: number;
	/** A header value (first one), lower-case name. */
	header: (name: string) => string | null;
	/** The parsed JSON body; `null` for an empty body, a non-JSON error answer or a stream. */
	json: unknown;
	/** The answer was a stream handed to `onChunk`. */
	streamed?: boolean;
};

function isEventStream(type: string | undefined): boolean {
	return (type ?? '').split(';')[0].trim().toLowerCase() === 'text/event-stream';
}

function isJson(type: string | undefined): boolean {
	const media = (type ?? '').split(';')[0].trim().toLowerCase();
	return media === 'application/json' || /^application\/[\w.+-]+\+json$/u.test(media);
}

function readHeader(headers: IncomingHttpHeaders, name: string): string | null {
	const value = headers[name.toLowerCase()];
	return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

/**
 * One request to an engine: the address is checked and resolved again, the checked
 * answer is pinned to the socket, redirects are an error, answers are JSON only and
 * at most 2 MB, connecting may take 5 s and the whole request 120 s.
 */
export async function engineRequest(raw: string, policy: EnginePolicy, init: EngineRequest = {}): Promise<EngineResponse> {
	const total = AbortSignal.timeout(init.totalTimeoutMs ?? TOTAL_TIMEOUT_MS);
	const signal = init.signal ? AbortSignal.any([init.signal, total]) : total;
	const reason = () => new EngineNetworkError(init.signal?.aborted ? 'aborted' : 'timeout');
	if (signal.aborted) throw reason();
	const target = await resolveEngineTarget(raw, policy);
	if (signal.aborted) throw reason();
	const payload = init.json !== undefined ? Buffer.from(JSON.stringify(init.json)) : init.body;
	const headers: Record<string, string> = { Accept: init.onChunk ? 'text/event-stream, application/json' : 'application/json', 'Accept-Encoding': 'identity', 'User-Agent': 'Groly/1.0', ...init.headers };
	if (payload) {
		headers['Content-Type'] = init.json !== undefined ? 'application/json' : init.contentType ?? 'application/octet-stream';
		headers['Content-Length'] = String(payload.length);
	}
	const maxBytes = init.maxBytes ?? MAX_RESPONSE_BYTES;
	return new Promise<EngineResponse>((resolve, reject) => {
		let settled = false;
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			clearTimeout(connectTimer);
			signal.removeEventListener('abort', onAbort);
			req.destroy();
			reject(error instanceof EngineNetworkError ? error : signal.aborted ? reason() : new EngineNetworkError('connect_failed'));
		};
		const onAbort = () => fail(reason());
		const send = target.url.protocol === 'https:' ? httpsRequest : httpRequest;
		const req = send(target.url, { method: init.method ?? (payload ? 'POST' : 'GET'), headers, agent: false, lookup: pinnedLookup(target.addresses) }, incoming => {
			clearTimeout(connectTimer);
			const status = incoming.statusCode ?? 502;
			if (status >= 300 && status < 400 && status !== 304) { incoming.destroy(); fail(new EngineNetworkError('redirect_refused')); return; }
			if (Number(incoming.headers['content-length']) > maxBytes) { incoming.destroy(); fail(new EngineNetworkError('response_too_large')); return; }
			const chunks: Buffer[] = [];
			let size = 0;
			const streamed = Boolean(init.onChunk) && status >= 200 && status < 300 && isEventStream(incoming.headers['content-type']);
			incoming.on('data', (chunk: Buffer) => {
				if (settled) return;
				size += chunk.length;
				if (size > maxBytes) { incoming.destroy(); fail(new EngineNetworkError('response_too_large')); return; }
				if (!streamed) { chunks.push(chunk); return; }
				try { init.onChunk!(chunk); } catch (error) { incoming.destroy(); fail(error); }
			});
			incoming.on('error', fail);
			incoming.on('end', () => {
				if (settled) return;
				if (streamed) {
					settled = true;
					signal.removeEventListener('abort', onAbort);
					resolve({ status, header: name => readHeader(incoming.headers, name), json: null, streamed: true });
					return;
				}
				const text = Buffer.concat(chunks).toString('utf8');
				const ok = status >= 200 && status < 300;
				let json: unknown = null;
				if (text.trim()) {
					if (isJson(incoming.headers['content-type'])) {
						try { json = JSON.parse(text); } catch { if (ok) { fail(new EngineNetworkError('not_json')); return; } }
					} else if (ok) { fail(new EngineNetworkError('not_json')); return; }
				}
				settled = true;
				signal.removeEventListener('abort', onAbort);
				resolve({ status, header: name => readHeader(incoming.headers, name), json });
			});
		});
		const connectTimer = setTimeout(() => fail(new EngineNetworkError('connect_timeout')), init.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
		req.on('socket', socket => {
			if (!socket.connecting) clearTimeout(connectTimer);
			else socket.once('connect', () => clearTimeout(connectTimer));
		});
		req.on('error', fail);
		signal.addEventListener('abort', onAbort, { once: true });
		req.end(payload);
	});
}
