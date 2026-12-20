import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyAddress, engineRequest, EngineNetworkError, resolveEngineTarget, sameEngineOrigin, type EngineResolver } from './network';
import { ipv6Bytes } from '#lib/server/ipAddress';

const fixed = (...addresses: string[]): EngineResolver => async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
const noDns: EngineResolver = async () => { throw new Error('no network in tests'); };

async function codeOf(promise: Promise<unknown>): Promise<string> {
	try { await promise; return 'ok'; } catch (error) { return error instanceof EngineNetworkError ? error.code : `other: ${String(error)}`; }
}

describe('engine address classes', () => {
	it('parses IPv6 with compression and a dotted tail', () => {
		expect(ipv6Bytes('::ffff:169.254.169.254')?.slice(10)).toEqual([0xff, 0xff, 169, 254, 169, 254]);
		expect(ipv6Bytes('[fd00:ec2::254]')?.slice(14)).toEqual([0x02, 0x54]);
		expect(ipv6Bytes('1::2::3')).toBeNull();
	});

	it('always blocks metadata, link-local, unspecified, multicast and broadcast', () => {
		for (const address of ['169.254.169.254', '169.254.0.1', '100.100.100.200', '0.0.0.0', '0.1.2.3', '224.0.0.1', '239.255.255.250', '255.255.255.255', '240.0.0.1',
			'::', 'fe80::1', 'febf::1', 'ff02::1', 'fd00:ec2::254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '2001:0:1::1', 'not-an-ip']) {
			expect(classifyAddress(address), address).toBe('blocked');
		}
	});

	it('tells loopback, the home network and public addresses apart', () => {
		for (const address of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) expect(classifyAddress(address), address).toBe('loopback');
		for (const address of ['10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.1.20', 'fd12:3456::1', 'fc00::1', '::ffff:192.168.1.2']) expect(classifyAddress(address), address).toBe('private');
		for (const address of ['93.184.216.34', '172.32.0.1', '100.64.0.1', '2606:4700::1111', '64:ff9b::5db8:d822']) expect(classifyAddress(address), address).toBe('public');
	});
});

describe('resolveEngineTarget', () => {
	it('refuses blocked addresses, odd spellings and credentials before any DNS', async () => {
		const cases: Array<[string, string]> = [
			['http://169.254.169.254/latest/meta-data', 'blocked_address'], ['https://[fe80::1]/', 'blocked_address'], ['https://[fd00:ec2::254]/', 'blocked_address'],
			['http://100.100.100.200/', 'blocked_address'], ['http://0.0.0.0:11434/', 'blocked_address'], ['http://[::]/', 'blocked_address'],
			['http://[::ffff:169.254.169.254]/', 'blocked_address'], ['https://255.255.255.255/', 'blocked_address'],
			['http://2130706433/', 'odd_address'], ['http://0x7f.0.0.1/', 'odd_address'], ['http://0177.0.0.1/', 'odd_address'], ['http://127.1/', 'odd_address'],
			['http://0xa9fea9fe/', 'odd_address'], ['https://user:pass@engine.example/', 'credentials_in_url'], ['ftp://engine.example/', 'url_invalid'],
			['https://engine.example/#x', 'url_invalid'], ['not a url', 'url_invalid']
		];
		for (const [url, code] of cases) expect(await codeOf(resolveEngineTarget(url, { allowLoopback: true, resolve: noDns })), url).toBe(code);
	});

	it('allows loopback only when the admin switched it on', async () => {
		for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8080/', 'http://[::1]:8080/', 'http://api.localhost/']) {
			expect(await codeOf(resolveEngineTarget(url, { allowLoopback: false, resolve: noDns })), url).toBe('loopback_not_allowed');
			expect((await resolveEngineTarget(url, { allowLoopback: true, resolve: noDns })).scope, url).toBe('loopback');
		}
		expect(await codeOf(resolveEngineTarget('https://sneaky.example/', { allowLoopback: false, resolve: fixed('127.0.0.1') }))).toBe('loopback_not_allowed');
	});

	it('allows http only inside the home network and https everywhere', async () => {
		expect((await resolveEngineTarget('http://192.168.1.20:11434/v1', { allowLoopback: false, resolve: noDns })).scope).toBe('private');
		expect((await resolveEngineTarget('http://nas.lan:11434/v1', { allowLoopback: false, resolve: fixed('192.168.1.20', 'fd00::20') })).scope).toBe('private');
		expect(await codeOf(resolveEngineTarget('http://api.example/v1', { allowLoopback: false, resolve: fixed('93.184.216.34') }))).toBe('http_needs_private');
		expect(await codeOf(resolveEngineTarget('http://split.example/v1', { allowLoopback: false, resolve: fixed('192.168.1.20', '93.184.216.34') }))).toBe('http_needs_private');
		const target = await resolveEngineTarget('https://api.example/v1', { allowLoopback: false, resolve: fixed('93.184.216.34') });
		expect(target.scope).toBe('public');
		expect(target.addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
	});

	it('refuses a name when any of its addresses is blocked, or when DNS fails', async () => {
		expect(await codeOf(resolveEngineTarget('https://mixed.example/', { allowLoopback: true, resolve: fixed('93.184.216.34', '169.254.169.254') }))).toBe('blocked_address');
		expect(await codeOf(resolveEngineTarget('https://gone.example/', { allowLoopback: true, resolve: noDns }))).toBe('dns_failed');
		expect(await codeOf(resolveEngineTarget('https://empty.example/', { allowLoopback: true, resolve: fixed() }))).toBe('dns_failed');
	});

	it('keeps an Azure polling address on the configured host and port', () => {
		const endpoint = 'https://groly.cognitiveservices.azure.com';
		expect(sameEngineOrigin(`${endpoint}/documentintelligence/documentModels/prebuilt-receipt/analyzeResults/1?api-version=2024-11-30`, endpoint).pathname).toContain('analyzeResults');
		for (const other of ['https://evil.example/analyzeResults/1', 'https://groly.cognitiveservices.azure.com:8443/x', 'http://groly.cognitiveservices.azure.com/x',
			'https://u:p@groly.cognitiveservices.azure.com/x', 'http://169.254.169.254/', 'nonsense']) {
			expect(() => sameEngineOrigin(other, endpoint), other).toThrow(EngineNetworkError);
		}
	});
});

describe('engineRequest against a local test server', () => {
	let server: Server;
	let base = '';
	const seen: Array<{ method?: string; url?: string; body: string; type?: string }> = [];

	beforeAll(async () => {
		server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', chunk => chunks.push(chunk));
			req.on('end', () => {
				seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString(), type: req.headers['content-type'] });
				if (req.url === '/json') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end('{"ok":true}'); return; }
				if (req.url === '/echo') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(Buffer.concat(chunks)); return; }
				if (req.url === '/accepted') { res.writeHead(202, { 'Operation-Location': `${base}/result/1` }); res.end(); return; }
				if (req.url === '/redirect') { res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' }); res.end(); return; }
				if (req.url === '/html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<h1>hi</h1>'); return; }
				if (req.url === '/broken') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{oops'); return; }
				if (req.url === '/limited') { res.writeHead(429, { 'Content-Type': 'text/plain', 'Retry-After': '7' }); res.end('slow down'); return; }
				if (req.url === '/huge') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(`"${'x'.repeat(3 * 1024 * 1024)}"`); return; }
				if (req.url === '/stream') {
					res.writeHead(200, { 'Content-Type': 'application/json' });
					const timer = setInterval(() => res.write(' '.repeat(64 * 1024)), 1);
					res.on('close', () => clearInterval(timer));
					return;
				}
				if (req.url === '/slow') { setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }, 2_000); return; }
				res.writeHead(404); res.end();
			});
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => { server.closeAllConnections(); server.close(); });

	const loopback = { allowLoopback: true, resolve: noDns };

	it('reads JSON, sends JSON and passes headers through', async () => {
		const answer = await engineRequest(`${base}/json`, loopback);
		expect(answer).toMatchObject({ status: 200, json: { ok: true } });
		const echo = await engineRequest(`${base}/echo`, loopback, { json: { items: [1, 2] }, headers: { Authorization: 'Bearer secret-value' } });
		expect(echo.json).toEqual({ items: [1, 2] });
		expect(seen.at(-1)).toMatchObject({ method: 'POST', type: 'application/json' });
		const accepted = await engineRequest(`${base}/accepted`, loopback, { body: Buffer.from([1, 2, 3]), contentType: 'image/jpeg' });
		expect(accepted.status).toBe(202);
		expect(accepted.json).toBeNull();
		expect(accepted.header('operation-location')).toBe(`${base}/result/1`);
	});

	it('refuses redirects, non-JSON answers and oversized answers', async () => {
		expect(await codeOf(engineRequest(`${base}/redirect`, loopback))).toBe('redirect_refused');
		expect(await codeOf(engineRequest(`${base}/html`, loopback))).toBe('not_json');
		expect(await codeOf(engineRequest(`${base}/broken`, loopback))).toBe('not_json');
		expect(await codeOf(engineRequest(`${base}/huge`, loopback))).toBe('response_too_large');
		expect(await codeOf(engineRequest(`${base}/stream`, loopback, { maxBytes: 256 * 1024 }))).toBe('response_too_large');
	});

	it('returns an error status with its headers but without a non-JSON body', async () => {
		const answer = await engineRequest(`${base}/limited`, loopback);
		expect(answer.status).toBe(429);
		expect(answer.header('retry-after')).toBe('7');
		expect(answer.json).toBeNull();
	});

	it('stops at the total time limit and on the caller signal', async () => {
		expect(await codeOf(engineRequest(`${base}/slow`, loopback, { totalTimeoutMs: 100 }))).toBe('timeout');
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 50);
		expect(await codeOf(engineRequest(`${base}/slow`, loopback, { signal: controller.signal }))).toBe('aborted');
	});

	it('refuses loopback without the switch, also behind a name', async () => {
		expect(await codeOf(engineRequest(`${base}/json`, { allowLoopback: false, resolve: noDns }))).toBe('loopback_not_allowed');
	});

	it('connects to the checked DNS answer and checks DNS again on every request (rebinding)', async () => {
		const port = (server.address() as AddressInfo).port;
		const answers = ['127.0.0.1', '169.254.169.254'];
		let calls = 0;
		const rebinding: EngineResolver = async () => [{ address: answers[Math.min(calls++, answers.length - 1)], family: 4 }];
		// The name does not exist anywhere: reaching the server proves the pinned answer was used
		const first = await engineRequest(`http://engine.invalid:${port}/json`, { allowLoopback: true, resolve: rebinding });
		expect(first.json).toEqual({ ok: true });
		expect(calls).toBe(1);
		expect(await codeOf(engineRequest(`http://engine.invalid:${port}/json`, { allowLoopback: true, resolve: rebinding }))).toBe('blocked_address');
	});

	it('never puts the URL query or a header into the error', async () => {
		try {
			await engineRequest(`${base}/redirect?key=abcd1234secret`, loopback, { headers: { 'api-key': 'abcd1234secret' } });
			expect.unreachable();
		} catch (error) {
			expect(String(error)).not.toContain('abcd1234secret');
			expect(JSON.stringify(error)).not.toContain('abcd1234secret');
		}
	});
});
