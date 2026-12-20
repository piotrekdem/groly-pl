// Engine 3: Azure AI Document Intelligence, model `prebuilt-receipt` (REST API
// v4.0, GA version 2024-11-30). The analysis is asynchronous: POST the photo, then
// poll the `Operation-Location` address, which must stay on the configured host and
// port. HTTP 429 (free tier limit) is a failure like any other: the scan keeps the
// built-in reading. Field confidence becomes the row confidence.
import { findReceiptNumber } from '#lib/receipts/detect';
import { headingsByText } from '#lib/receipts/sections';
import type { SecretBox } from '#lib/server/secretBox';
import { failureOf, statusFailure } from './engineErrors';
import { engineRequest, sameEngineOrigin, type EnginePolicy } from './network';
import { registerEngine } from './orchestrator';
import { openKey, type EngineSettingsRow } from './settings';
import { EngineFailure, type EngineImage, type ReceiptEngine } from './types';

export const AZURE_API_VERSION = '2024-11-30';
const MODEL = 'prebuilt-receipt';
const MAX_POLLS = 120;
const DEFAULT_POLL_MS = 1_000;
const MAX_POLL_MS = 5_000;

export type AzureTarget = { endpoint: string; key: string; policy: EnginePolicy; pollMs?: number };

type Field = {
	type?: string; content?: string; confidence?: number;
	valueString?: string; valueDate?: string; valueTime?: string; valueNumber?: number; valueInteger?: number;
	valueCurrency?: { amount?: number; currencyCode?: string };
	valueArray?: Field[]; valueObject?: Record<string, Field>;
};

const textOf = (field: Field | undefined) => field?.valueString ?? field?.content ?? null;
const numberOf = (field: Field | undefined) => field?.valueNumber ?? field?.valueInteger ?? null;
const amountOf = (field: Field | undefined) => field?.valueCurrency?.amount ?? field?.valueNumber ?? null;

const AMOUNT = /-?\d{1,6}[.,]\d{2}(?!\d)/gu;

/** The last amount written in an item's own text ("HACHE 20.18" → 20.18), when no price field came. */
function contentAmount(content: string | undefined): number | null {
	const found = [...(content ?? '').matchAll(AMOUNT)].at(-1)?.[0];
	return found ? Number(found.replace(',', '.')) : null;
}

/** The item's name from its own text when Azure gave no Description: the words before the amounts. */
function contentName(content: string | undefined): string | null {
	const name = (content ?? '').split(/\r?\n/u)[0].replace(AMOUNT, ' ').replace(/[€$£]|\b(?:EUR|PLN)\b/gu, ' ').replace(/\s+/gu, ' ').trim();
	return /\p{L}/u.test(name) ? name : null;
}

type MappedItem = {
	name: string | null; code: string | null; quantity: number; unit: 'kg' | null; unitPrice: number | null;
	amount: number | null; discount: number; vat: null; confidence: number | null; section?: string;
};
type AzureWord = { content?: string; confidence?: number; span?: { offset?: number; length?: number } };

/** A plain product line of the raw text: a name with a letter, then one amount at the end ("HACHE 20.18"). */
const PRODUCT_LINE = /^(?<name>[^\d\s].*?\p{L}.*?)\s+(?<amount>\d{1,6}[.,]\d{2})\s*(?:€|EUR)?\s*[A-Z]?$/u;
/** The line that closes the item list: Total (not a subtotal), or its Polish, French and German forms. */
const TOTAL_LINE = /^\s*(?:total|suma|razem|summe|montant|net\s+[àa]\s+payer|[àa]\s+payer)\b/iu;
/** Lines that look like "<name> <amount>" but are not products. */
const NOT_PRODUCT = /\b(?:sous[-\s]?total|subtotal|tva|vat|ptu|mwst|remise|rabat|carte|cb|esp[eè]ces|rendu|reste|change)\b/iu;

const cents = (value: number) => Math.round(value * 100);

/**
 * Azure sometimes leaves a plain product line out of `Items` (seen with the one-word
 * "HACHE 20.18" on an E.Leclerc receipt). When the items add up to less than Total,
 * the raw text between the first item and the Total line is scanned for unused
 * "<NAME> <AMOUNT>" lines; each one that brings the sum closer to Total is added
 * with quantity 1, at its place in the receipt order. Its confidence is the lowest
 * word confidence of that line, when Azure gives the words.
 */
function recoverContentLines(result: unknown, fields: Record<string, Field>, items: MappedItem[]): void {
	const total = amountOf(fields.Total);
	const analyze = (result as { analyzeResult?: { content?: unknown; pages?: Array<{ words?: AzureWord[] }> } }).analyzeResult;
	const content = typeof analyze?.content === 'string' ? analyze.content : '';
	if (total === null || !content) return;
	let missing = cents(total) - items.reduce((sum, item) => sum + cents(item.amount ?? 0), 0);
	if (missing <= 0) return;

	const lines: Array<{ text: string; offset: number }> = [];
	let offset = 0;
	for (const text of content.split('\n')) {
		lines.push({ text: text.replace(/\r$/u, '').trim(), offset });
		offset += text.length + 1;
	}
	const normal = (text: string) => text.replace(/\s+/gu, ' ').trim();
	// Each item takes the raw lines of its own text, in order, so they are not read twice.
	const used = new Set<number>();
	const itemLine: number[] = [];
	let from = 0;
	for (const entry of fields.Items?.valueArray ?? []) {
		const own = (entry.content ?? '').split(/\r?\n/u).map(normal).filter(Boolean);
		const start = own.length ? lines.findIndex((line, index) => index >= from && !used.has(index) && normal(line.text) === own[0]) : -1;
		if (start < 0) { itemLine.push(-1); continue; }
		for (let index = start; index < start + own.length && index < lines.length; index++) used.add(index);
		itemLine.push(start);
		from = start + 1;
	}
	const placed = itemLine.filter(index => index >= 0);
	if (!placed.length) return;
	const first = Math.min(...placed);
	const end = lines.findIndex((line, index) => index > first && TOTAL_LINE.test(line.text));
	if (end < 0) return;

	const words = (analyze?.pages ?? []).flatMap(page => page.words ?? []);
	const lineConfidence = (line: { text: string; offset: number }) => {
		const own = words.filter(word => {
			const at = word.span?.offset;
			return at !== undefined && at >= line.offset && at < line.offset + line.text.length + 1;
		}).map(word => word.confidence).filter((value): value is number => typeof value === 'number');
		return own.length ? Math.min(...own) : null;
	};

	for (let index = first + 1; index < end && missing > 0; index++) {
		if (used.has(index)) continue;
		const found = PRODUCT_LINE.exec(lines[index].text);
		if (!found?.groups || NOT_PRODUCT.test(found.groups.name)) continue;
		const amount = Number(found.groups.amount.replace(',', '.'));
		const value = cents(amount);
		// Only a line that brings the items closer to Total.
		if (value <= 0 || Math.abs(missing - value) >= missing) continue;
		const position = itemLine.findIndex(line => line > index);
		const at = position < 0 ? items.length : Math.min(position, items.length);
		items.splice(at, 0, {
			name: found.groups.name.replace(/\s+/gu, ' ').trim(), code: null, quantity: 1, unit: null, unitPrice: amount,
			amount, discount: 0, vat: null, confidence: lineConfidence(lines[index])
		});
		itemLine.splice(at, 0, index);
		used.add(index);
		missing -= value;
	}
}

/**
 * Azure receipt fields in the shape of ReceiptExtraction (checked by the validator
 * afterwards). Every entry of `Items` is an item, whatever its name looks like: a
 * short one-word name ("HACHE 20.18", no Quantity → 1) is a product, not a section
 * heading. A missing Description or price is taken from the entry's own text.
 * The amount's confidence is the one of TotalPrice when Azure gives it.
 */
export function mapAzureReceipt(result: unknown): unknown {
	const documents = (result as { analyzeResult?: { documents?: Array<{ fields?: Record<string, Field>; confidence?: number }> } } | null)?.analyzeResult?.documents;
	const fields = documents?.[0]?.fields;
	if (!fields) return null;
	const items: MappedItem[] = (fields.Items?.valueArray ?? []).map(entry => {
		const item = entry.valueObject ?? {};
		const quantity = numberOf(item.Quantity);
		const price = amountOf(item.Price);
		const total = amountOf(item.TotalPrice) ?? (price !== null ? Math.round(price * (quantity ?? 1) * 100) / 100 : contentAmount(entry.content));
		const unit = /\bkg\b/iu.test(item.QuantityUnit?.valueString ?? item.QuantityUnit?.content ?? '') ? 'kg' as const : null;
		return {
			name: textOf(item.Description) ?? contentName(entry.content),
			code: textOf(item.ProductCode),
			quantity: quantity ?? 1,
			unit,
			unitPrice: price,
			amount: total,
			discount: 0,
			vat: null,
			confidence: item.TotalPrice?.confidence ?? entry.confidence ?? null
		};
	});
	recoverContentLines(result, fields, items);
	// Department headings of the raw text (">> LEGUMES") for the items under them.
	const content = (result as { analyzeResult?: { content?: unknown } }).analyzeResult?.content;
	if (typeof content === 'string' && content) {
		const headings = headingsByText(items.map(item => item.name ?? ''), content.split(/\r?\n/u).map(text => ({ text })));
		headings.forEach((heading, index) => { if (heading) items[index].section = heading; });
	}
	const date = fields.TransactionDate?.valueDate ?? null;
	const time = fields.TransactionTime?.valueTime?.slice(0, 5) ?? null;
	return {
		storeName: textOf(fields.MerchantName),
		purchasedAt: date ? (time ? `${date}T${time}` : date) : null,
		currency: fields.Total?.valueCurrency?.currencyCode ?? null,
		items,
		total: amountOf(fields.Total),
		itemCount: null,
		subtotalHT: amountOf(fields.Subtotal),
		receiptNumber: azureReceiptNumber(result, fields)
	};
}

/**
 * The receipt number: a field Azure may give (ReceiptNumber, TransactionId), else
 * the line of the raw text the built-in parser recognises ("Ticket 0325",
 * "TRANS-NO 4711", "Beleg-Nr. 12", "Receipt # 88"). Checked by the validator.
 */
function azureReceiptNumber(result: unknown, fields: Record<string, Field>): string | null {
	const field = textOf(fields.ReceiptNumber) ?? textOf(fields.TransactionId);
	if (field) return field;
	const content = (result as { analyzeResult?: { content?: unknown } }).analyzeResult?.content;
	if (typeof content !== 'string' || !content) return null;
	return findReceiptNumber(content.split(/\r?\n/u).map(text => ({ text, confidence: 100 })));
}

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
	if (signal.aborted) { reject(new EngineFailure('timeout')); return; }
	const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
	const stop = () => { clearTimeout(timer); reject(new EngineFailure('timeout')); };
	signal.addEventListener('abort', stop, { once: true });
});

/** One receipt through prebuilt-receipt: submit, then poll until it succeeds or fails. */
export async function azureExtract(target: AzureTarget, image: EngineImage, signal: AbortSignal): Promise<unknown> {
	const headers = { 'Ocp-Apim-Subscription-Key': target.key };
	try {
		const submit = await engineRequest(`${target.endpoint}/documentintelligence/documentModels/${MODEL}:analyze?api-version=${AZURE_API_VERSION}`, target.policy, {
			method: 'POST', json: { base64Source: base64(image.bytes) }, headers, signal
		});
		if (submit.status !== 202) throw statusFailure(submit);
		const location = submit.header('operation-location');
		if (!location) throw new EngineFailure('invalid_answer', 'operation_location');
		const poll = sameEngineOrigin(location, target.endpoint).href;
		// Azure says how long to wait (Retry-After, seconds) on each answer.
		const delay = (header: string | null) => {
			const seconds = header === null ? NaN : Number(header);
			return Math.min(MAX_POLL_MS, target.pollMs ?? (Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_POLL_MS));
		};
		let next = delay(submit.header('retry-after'));
		for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
			await wait(next, signal);
			const answer = await engineRequest(poll, target.policy, { headers, signal });
			next = delay(answer.header('retry-after'));
			if (answer.status !== 200) throw statusFailure(answer);
			const status = (answer.json as { status?: unknown } | null)?.status;
			if (status === 'succeeded') return mapAzureReceipt(answer.json);
			if (status === 'failed' || status === 'canceled') throw new EngineFailure('failed', 'analysis');
			if (status !== 'running' && status !== 'notStarted') throw new EngineFailure('invalid_answer');
		}
		throw new EngineFailure('timeout');
	} catch (error) {
		throw failureOf(error);
	}
}

export function createAzureEngine(row: EngineSettingsRow, box: SecretBox | null): ReceiptEngine {
	const key = openKey(row, 'azureKey', box);
	const endpoint = row.azureEndpoint;
	return {
		id: 'azure',
		available() {
			if (row.azureKey !== null && key === null) return { ok: false, reason: 'key_unreadable' };
			if (!endpoint || !key) return { ok: false, reason: 'not_configured' };
			return { ok: true };
		},
		extract(image, _hints, signal) {
			if (!endpoint || !key) throw new EngineFailure('not_configured');
			return azureExtract({ endpoint, key, policy: { allowLoopback: row.allowLoopback } }, image, signal);
		}
	};
}

registerEngine('azure', createAzureEngine);
