#!/usr/bin/env node
// @ts-nocheck: a plain test fixture, run as its own process
// Stands in for llama-server in tests: same flags, /health while loading, an
// OpenAI-compatible /v1/chat/completions that needs the key from LLAMA_API_KEY.
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const flag = name => args[args.indexOf(name) + 1];
const started = Date.now();
const loadMs = 150;
const reading = {
	storeName: 'GROLY TEST MARKET', purchasedAt: '2026-12-01T10:30', currency: 'EUR', total: 10.98, itemCount: null, subtotalHT: null,
	items: [{ name: 'APPLES 1KG', amount: 2.4 }, { name: 'BREAD', amount: 1.85 }, { name: 'MILK', amount: 1.98, quantity: 2, unitPrice: 0.99 }, { name: 'COFFEE', amount: 4.75 }]
};
let active = 0;
const server = createServer((req, res) => {
	const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
	if (req.url === '/health') { send(Date.now() - started < loadMs ? 503 : 200, { status: 'ok' }); return; }
	if (req.headers.authorization !== `Bearer ${process.env.LLAMA_API_KEY}`) { send(401, { error: 'unauthorized' }); return; }
	if (req.url === '/v1/info') { send(200, { args, env: Object.keys(process.env).sort(), pid: process.pid }); return; }
	if (req.url === '/v1/crash') { send(200, {}); setTimeout(() => process.exit(9), 10); return; }
	if (req.url === '/v1/chat/completions') {
		active++;
		const overlap = active > 1;
		req.resume();
		setTimeout(() => { active--; send(200, { choices: [{ message: { content: JSON.stringify({ ...reading, storeName: overlap ? 'OVERLAP' : reading.storeName }) } }] }); }, 40);
		return;
	}
	send(404, {});
});
server.listen(Number(flag('--port')), flag('--host'));
process.on('SIGTERM', () => { server.close(); process.exit(0); });
