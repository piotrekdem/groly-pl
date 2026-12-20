import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SecretBox } from '#lib/server/secretBox';
import { AZURE_API_VERSION, azureExtract, createAzureEngine, mapAzureReceipt } from './azure';
import { engineFactory } from './orchestrator';
import { validateExtraction } from './schema';
import { keyAad, type EngineSettingsRow } from './settings';
import { scoreTestReading, testReceiptImage } from './testReceipt';
import { EngineFailure } from './types';

// A recorded answer for the synthetic test receipt (no personal data).
const SUCCEEDED = JSON.parse(readFileSync(new URL('./fixtures/azure-receipt-succeeded.json', import.meta.url), 'utf8'));
const KEY = 'azure-key-0123456789abcdef';

type Scenario = { submit: number; location: (base: string) => string | null; polls: Array<{ status: number; body: unknown }> };
let scenario: Scenario;
const seen: Array<{ method?: string; url?: string; key?: string; body?: any }> = [];
let server: Server;
let base = '';

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
	res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
	res.end(body === null ? undefined : JSON.stringify(body));
};

beforeAll(async () => {
	server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', chunk => chunks.push(chunk));
		req.on('end', () => {
			const text = Buffer.concat(chunks).toString();
			seen.push({ method: req.method, url: req.url, key: req.headers['ocp-apim-subscription-key'] as string | undefined, body: text ? JSON.parse(text) : undefined });
			if (req.method === 'POST') {
				if (scenario.submit !== 202) { json(res, scenario.submit, { error: { code: String(scenario.submit), message: `key ${KEY}` } }); return; }
				const location = scenario.location(base);
				res.writeHead(202, { ...(location ? { 'Operation-Location': location } : {}), 'Retry-After': '0' });
				res.end();
				return;
			}
			const next = scenario.polls.shift() ?? { status: 500, body: {} };
			json(res, next.status, next.body, { 'Retry-After': '0' });
		});
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
	seen.length = 0;
	scenario = {
		submit: 202,
		location: origin => `${origin}/documentintelligence/documentModels/prebuilt-receipt/analyzeResults/0f1e2d?api-version=${AZURE_API_VERSION}`,
		polls: [{ status: 200, body: { status: 'notStarted' } }, { status: 200, body: { status: 'running' } }, { status: 200, body: SUCCEEDED }]
	};
});

const target = () => ({ endpoint: base, key: KEY, policy: { allowLoopback: true }, pollMs: 0 });
async function code(promise: Promise<unknown>) {
	try { await promise; return 'ok'; } catch (error) {
		expect(String(error)).not.toContain(KEY);
		return error instanceof EngineFailure ? `${error.code}${error.detail ? `:${error.detail}` : ''}` : String(error);
	}
}

describe('Azure Document Intelligence adapter', () => {
	it('submits the photo, polls Operation-Location and maps the receipt fields', async () => {
		const answer = await azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000));
		expect(seen.map(entry => entry.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
		expect(seen[0].url).toBe(`/documentintelligence/documentModels/prebuilt-receipt:analyze?api-version=${AZURE_API_VERSION}`);
		expect(seen.every(entry => entry.key === KEY)).toBe(true);
		expect(seen[0].body.base64Source).toMatch(/^\/9j\//u);
		const reading = validateExtraction(answer)!;
		expect(reading).toMatchObject({ storeName: 'GROLY TEST MARKET', purchasedAt: '2026-12-01T10:30', currency: 'EUR', total: 10.98 });
		expect(reading.items.map(item => [item.name, item.quantity, item.unitPrice, item.amount, item.confidence])).toEqual([
			['APPLES 1KG', 1, null, 2.4, 97], ['BREAD', 1, null, 1.85, 97], ['MILK', 2, 0.99, 1.98, 96], ['COFFEE', 1, 4.75, 4.75, 45]
		]);
		expect(scoreTestReading(reading)).toMatchObject({ itemsMatched: 4, totalMatches: true });
	});

	it('refuses a polling address on another host or port', async () => {
		scenario.location = () => 'http://169.254.169.254/latest/meta-data';
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('network:operation_host_mismatch');
		scenario.location = origin => origin.replace(/:\d+$/u, ':1');
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('network:operation_host_mismatch');
		scenario.location = () => null;
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('invalid_answer:operation_location');
		// Only the submit went out: nothing was polled elsewhere.
		expect(seen.filter(entry => entry.method === 'GET')).toHaveLength(0);
	});

	it('turns the free tier limit, a wrong key and a failed analysis into codes', async () => {
		scenario.submit = 429;
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('rate_limited');
		scenario.submit = 401;
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('refused:401');
		// Azure out of capacity is the service overloaded, never the local model's queue.
		scenario.submit = 503;
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('overloaded:503');
		scenario.submit = 202;
		scenario.polls = [{ status: 429, body: {} }];
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('rate_limited');
		scenario.polls = [{ status: 200, body: { status: 'failed', error: { code: 'InvalidContent' } } }];
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('failed:analysis');
		scenario.polls = [{ status: 200, body: { status: 'weird' } }];
		expect(await code(azureExtract(target(), testReceiptImage(), AbortSignal.timeout(5000)))).toBe('invalid_answer');
	});

	it('stops polling when the reading takes too long', async () => {
		scenario.polls = new Array(50).fill({ status: 200, body: { status: 'running' } });
		expect(await code(azureExtract({ ...target(), pollMs: 20 }, testReceiptImage(), AbortSignal.timeout(100)))).toMatch(/^timeout/u);
	});

	it('keeps a short one-word item without Quantity (HACHE 20.18) as a product with quantity 1', () => {
		const answer = (items: unknown[]) => ({ analyzeResult: { documents: [{ fields: {
			MerchantName: { valueString: 'E.Leclerc' }, Total: { valueCurrency: { amount: 29.27, currencyCode: 'EUR' } },
			Items: { valueArray: items }
		} }] } });
		const merguez = { confidence: 0.94, content: 'MERGUEZ TRAD 9.09', valueObject: { Description: { valueString: 'MERGUEZ TRAD' }, TotalPrice: { valueCurrency: { amount: 9.09 }, confidence: 0.95 } } };
		const hache = { confidence: 0.91, content: 'HACHE 20.18', valueObject: { Description: { valueString: 'HACHE', confidence: 0.9 }, TotalPrice: { valueCurrency: { amount: 20.18 }, confidence: 0.96 } } };
		// The same line when Azure gave only the entry's text.
		const bare = { confidence: 0.9, content: 'HACHE 20.18', valueObject: {} };
		for (const entry of [hache, bare]) {
			const reading = validateExtraction(mapAzureReceipt(answer([merguez, entry])))!;
			expect(reading.items.map(item => [item.name, item.quantity, item.amount])).toEqual([['MERGUEZ TRAD', 1, 9.09], ['HACHE', 1, 20.18]]);
		}
		expect(validateExtraction(mapAzureReceipt(answer([hache])))!.items[0].confidence).toBe(96);
	});

	it('takes the department headings from the raw text of the receipt', () => {
		const item = (name: string, amount: number) => ({ confidence: 0.95, content: `${name} ${amount}`, valueObject: { Description: { valueString: name }, TotalPrice: { valueCurrency: { amount } } } });
		const answer = { analyzeResult: { content: 'E.LECLERC\n>> BOUCHERIE TRAD.\nMERGUEZ TRAD 9.09\n>> VAISSELLES\nASSIETTE 3.50\nTOTAL 12.59', documents: [{ fields: {
			Items: { valueArray: [item('MERGUEZ TRAD', 9.09), item('ASSIETTE', 3.5)] }
		} }] } };
		const reading = validateExtraction(mapAzureReceipt(answer))!;
		expect(reading.items.map(entry => [entry.name, entry.section])).toEqual([['MERGUEZ TRAD', '>> BOUCHERIE TRAD.'], ['ASSIETTE', '>> VAISSELLES']]);
	});

	it('maps the receipt number from a field or from the raw text, never a card number', () => {
		const answer = (content: string, fields: Record<string, unknown> = {}) => ({ analyzeResult: { content, documents: [{ fields: { Items: { valueArray: [] }, ...fields } }] } });
		const number = (value: unknown) => validateExtraction(mapAzureReceipt(value))!.receiptNumber;
		expect(number(answer('LECLERC\nTicket 0325 Caisse 002 le 05/12/2026\nTotal 5,46'))).toBe('0325');
		expect(number(answer('REWE\nBeleg-Nr. 4711\nSUMME 3,10'))).toBe('4711');
		expect(number(answer('', { TransactionId: { valueString: 'TRANS-NO 88' } }))).toBe('TRANS-NO 88');
		expect(number(answer('CARTE **** **** **** 1234\nTOTAL 3,10'))).toBeNull();
	});

	it('adds a product line Azure left out of Items when the items fall short of Total (HACHE 20.18)', () => {
		const content = ['E.Leclerc', 'MERGUEZ TRAD 9.09', 'HACHE 20.18', 'PAIN 1.20', 'TVA 5.5% 1.10', 'Total 3 articles 30.47', 'CB 30.47'].join('\n');
		const offsetOf = (text: string) => content.indexOf(text);
		const item = (text: string, amount: number) => ({ confidence: 0.95, content: text, valueObject: { Description: { valueString: text.replace(/\s\d.*$/u, '') }, TotalPrice: { valueCurrency: { amount }, confidence: 0.97 } } });
		const answer = (items: unknown[], total: number, words: unknown[] = []) => ({ analyzeResult: { content, pages: [{ words }], documents: [{ fields: {
			MerchantName: { valueString: 'E.Leclerc' }, Total: { valueCurrency: { amount: total, currencyCode: 'EUR' } },
			Items: { valueArray: items }
		} }] } });
		const words = [{ content: 'HACHE', confidence: 0.93, span: { offset: offsetOf('HACHE'), length: 5 } }, { content: '20.18', confidence: 0.88, span: { offset: offsetOf('20.18'), length: 5 } }];
		const reading = validateExtraction(mapAzureReceipt(answer([item('MERGUEZ TRAD 9.09', 9.09), item('PAIN 1.20', 1.2)], 30.47, words)))!;
		// Inserted in receipt order, quantity 1, its confidence the lowest of its words; TVA and Total stay out.
		expect(reading.items.map(entry => [entry.name, entry.quantity, entry.amount])).toEqual([['MERGUEZ TRAD', 1, 9.09], ['HACHE', 1, 20.18], ['PAIN', 1, 1.2]]);
		expect(reading.items[1].confidence).toBe(88);

		// Items that already add up to Total, or a line that would overshoot it, change nothing.
		const full = validateExtraction(mapAzureReceipt(answer([item('MERGUEZ TRAD 9.09', 9.09), item('HACHE 20.18', 20.18), item('PAIN 1.20', 1.2)], 30.47)))!;
		expect(full.items).toHaveLength(3);
		const short = validateExtraction(mapAzureReceipt(answer([item('MERGUEZ TRAD 9.09', 9.09), item('PAIN 1.20', 1.2)], 12.29)))!;
		expect(short.items.map(entry => entry.name)).toEqual(['MERGUEZ TRAD', 'PAIN']);
		// Without the raw text there is nothing to recover.
		const noText = answer([item('MERGUEZ TRAD 9.09', 9.09)], 30.47) as { analyzeResult: { content?: string } };
		delete noText.analyzeResult.content;
		expect(validateExtraction(mapAzureReceipt(noText))!.items).toHaveLength(1);
	});

	it('maps nothing from an answer without a document', () => {
		expect(mapAzureReceipt({ analyzeResult: { documents: [] } })).toBeNull();
		expect(mapAzureReceipt(null)).toBeNull();
	});

	it('is available only with an endpoint and a readable key', () => {
		const box = new SecretBox([randomBytes(32)], randomBytes(16));
		const row = (patch: Partial<EngineSettingsRow>) => ({ azureEndpoint: null, azureKey: null, allowLoopback: false, ...patch }) as EngineSettingsRow;
		expect(createAzureEngine(row({ azureEndpoint: base }), box).available()).toEqual({ ok: false, reason: 'not_configured' });
		expect(createAzureEngine(row({ azureEndpoint: base, azureKey: box.seal(KEY, keyAad('azureKey')) }), box).available()).toEqual({ ok: true });
		// A key sealed for the other field does not open here.
		expect(createAzureEngine(row({ azureEndpoint: base, azureKey: box.seal(KEY, keyAad('openaiKey')) }), box).available()).toEqual({ ok: false, reason: 'key_unreadable' });
		expect(engineFactory('azure')).toBe(createAzureEngine);
	});
});
