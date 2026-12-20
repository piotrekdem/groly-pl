// Engine 4: any service with an OpenAI-compatible chat API that reads images
// (Gemini's compatible endpoint, OpenRouter, Ollama or llama-server on the home
// network, anything else). Also the way the local model (engine 2, llama-server)
// is spoken to. Every request goes through the engine network policy.
import type { ReceiptLanguage } from '#lib/receipts/index';
import type { SecretBox } from '#lib/server/secretBox';
import { engineRequest, type EnginePolicy } from './network';
import { ChatStream } from './chatStream';
import { failureOf, statusFailure } from './engineErrors';
import { registerEngine } from './orchestrator';
import { RECEIPT_EXTRACTION_SCHEMA, jsonFromText } from './schema';
import { openKey, type EngineSettingsRow, type OpenAiPreset } from './settings';
import { EngineFailure, type EngineHints, type EngineImage, type ProgressReport, type ReceiptEngine } from './types';

/** Ready-made settings: the address to start from and whether the service needs a key. */
export const OPENAI_PRESET_DEFAULTS: Record<OpenAiPreset, { baseUrl: string | null; needsKey: boolean }> = {
	gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true },
	openrouter: { baseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
	ollama: { baseUrl: 'http://host.docker.internal:11434/v1', needsKey: false },
	llama_server: { baseUrl: 'http://host.docker.internal:8080/v1', needsKey: false },
	custom: { baseUrl: null, needsKey: false }
};

const INSTRUCTIONS: Record<ReceiptLanguage, string> = {
	pl: 'Odczytaj paragon ze zdjęcia. Przepisz każdą pozycję dokładnie tak, jak jest wydrukowana: nazwę, ilość, cenę jednostkową, kwotę i rabat. Nie wymyślaj pozycji ani kwot, których nie widać. Podaj też numer paragonu (receiptNumber), np. z linii „Nr paragonu”, „Ticket”, „TRANS-NO”, „Beleg-Nr.” lub „Receipt #”, ale nigdy numer karty, telefonu ani NIP; gdy go nie ma, null. Dla każdej pozycji podaj w names krótką nazwę rodzajową produktu po polsku, francusku, angielsku i niemiecku, bez marki, gramatury i kodu sklepu. W section podaj nagłówek działu wydrukowany nad pozycją (np. „>> LEGUMES”, „NABIAŁ”), a gdy go nie ma, null. Odpowiedz wyłącznie obiektem JSON zgodnym ze schematem.',
	fr: 'Lis le ticket de caisse sur la photo. Recopie chaque article exactement comme il est imprimé : nom, quantité, prix unitaire, montant et remise. N’invente aucun article ni montant invisible. Donne aussi le numéro du ticket (receiptNumber), par exemple d’une ligne « Ticket », « TRANS-NO », « Beleg-Nr. » ou « Receipt # », jamais un numéro de carte, de téléphone ou de SIRET ; null s’il n’y en a pas. Pour chaque article, donne dans names un nom générique court du produit en polonais, français, anglais et allemand, sans marque, poids ni code magasin. Dans section, donne le titre de rayon imprimé au-dessus de l’article (par ex. « >> LEGUMES », « >> BOUCHERIE »), ou null s’il n’y en a pas. Réponds uniquement par un objet JSON conforme au schéma.',
	de: 'Lies den Kassenbon auf dem Foto. Übernimm jede Position genau wie gedruckt: Name, Menge, Einzelpreis, Betrag und Rabatt. Erfinde keine Positionen oder Beträge, die nicht zu sehen sind. Gib auch die Belegnummer an (receiptNumber), etwa aus einer Zeile „Beleg-Nr.“, „Bon-Nr.“, „TRANS-NO“, „Ticket“ oder „Receipt #“, nie eine Karten-, Telefon- oder Steuernummer; null, wenn keine da ist. Gib für jede Position in names einen kurzen Gattungsnamen des Produkts auf Polnisch, Französisch, Englisch und Deutsch an, ohne Marke, Gewicht oder Shop-Code. Gib in section die über der Position gedruckte Abteilungsüberschrift an (z. B. „>> LEGUMES“, „OBST & GEMÜSE“), sonst null. Antworte nur mit einem JSON-Objekt nach dem Schema.',
	en: 'Read the receipt in the photo. Copy every item exactly as printed: name, quantity, unit price, amount and discount. Do not invent items or amounts that are not visible. Also give the receipt number (receiptNumber), e.g. from a line "Receipt #", "Ticket", "TRANS-NO" or "Beleg-Nr.", never a card, phone or tax number; null when there is none. For every item give in names a short generic product name in Polish, French, English and German, without brand, size or shop code. In section give the department heading printed above the item (e.g. ">> LEGUMES", "BAKERY"), or null when there is none. Answer with a JSON object that follows the schema, and nothing else.'
};

/** The JSON shape spelled out, for servers that ignore `response_format`. */
const SHAPE = 'JSON: {"storeName":string|null,"purchasedAt":"YYYY-MM-DDTHH:MM"|null,"currency":"EUR"|"PLN"|...|null,"items":[{"name":string,"code":string|null,"quantity":number,"unit":"kg"|null,"unitPrice":number|null,"amount":number,"discount":number,"vat":string|null,"confidence":number|null,"names":{"pl":string|null,"fr":string|null,"en":string|null,"de":string|null}|null,"section":string|null}],"total":number|null,"itemCount":integer|null,"subtotalHT":number|null,"receiptNumber":string|null}';

export type OpenAiTarget = { baseUrl: string; model: string; key: string | null; policy: EnginePolicy };

/**
 * How one reading is asked for. The local model streams its answer (progress),
 * may write up to `maxTokens` (long receipts) and may take up to `totalTimeoutMs`.
 */
export type ChatOptions = {
	stream?: boolean; maxTokens?: number; totalTimeoutMs?: number; progress?: ProgressReport;
	/** The server reads one receipt at a time for everybody (llama-server, Ollama): its 503 means busy. */
	sharedQueue?: boolean;
};

function base64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** The text of the first choice; some servers send it as a list of parts. */
export function answerText(json: unknown): string | null {
	const content = (json as { choices?: Array<{ message?: { content?: unknown } }> } | null)?.choices?.[0]?.message?.content;
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) return content.map(part => typeof part?.text === 'string' ? part.text : '').join('');
	return null;
}

export function headers(key: string | null): Record<string, string> {
	return key ? { Authorization: `Bearer ${key}` } : {};
}

/**
 * Reads one receipt: the photo as a data URL, the schema as `response_format`.
 * A server that refuses `response_format` (400/422) is asked once more without it,
 * with the shape in the prompt; our validator checks the answer either way. With
 * `stream`, the answer is read as server-sent events and progress is reported.
 */
export async function chatExtract(target: OpenAiTarget, image: EngineImage, hints: EngineHints, signal: AbortSignal, options: ChatOptions = {}): Promise<unknown> {
	const instructions = INSTRUCTIONS[hints.language ?? 'en'];
	const context = [hints.country ? `Country: ${hints.country}.` : '', hints.currency ? `Currency: ${hints.currency}.` : ''].filter(Boolean).join(' ');
	const request = (structured: boolean) => ({
		model: target.model,
		temperature: 0,
		...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
		...(options.stream ? { stream: true } : {}),
		messages: [
			{ role: 'system', content: structured ? instructions : `${instructions}\n${SHAPE}` },
			{ role: 'user', content: [
				{ type: 'text', text: context || 'Receipt photo:' },
				{ type: 'image_url', image_url: { url: `data:${image.mime};base64,${base64(image.bytes)}` } }
			] }
		],
		...(structured ? { response_format: { type: 'json_schema', json_schema: { name: 'receipt_extraction', strict: true, schema: RECEIPT_EXTRACTION_SCHEMA } } } : {})
	});
	const progress = options.progress ?? (() => {});
	let stream: ChatStream | null = null;
	const ask = (structured: boolean) => {
		stream = options.stream ? new ChatStream(state => progress({ phase: 'generating_items', tokens: state.tokens, itemsSoFar: state.itemsSoFar })) : null;
		const current = stream;
		return engineRequest(`${target.baseUrl}/chat/completions`, target.policy, {
			method: 'POST', json: request(structured), headers: headers(target.key), signal,
			...(options.totalTimeoutMs ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
			// The stream of a long receipt is bigger than one JSON answer (one event per token).
			...(current ? { onChunk: (chunk: Buffer) => current.push(chunk), maxBytes: 16 * 1024 * 1024 } : {})
		});
	};
	try {
		progress({ phase: 'analyzing_image', tokens: options.stream ? 0 : null, itemsSoFar: options.stream ? 0 : null });
		let response = await ask(true);
		if (response.status === 400 || response.status === 422) response = await ask(false);
		if (response.status === 503 && options.sharedQueue) throw new EngineFailure('busy', '503');
		if (response.status < 200 || response.status >= 300) throw statusFailure(response);
		let text: string | null;
		let truncated = false;
		const streamed = stream as ChatStream | null;
		if (response.streamed && streamed) {
			const state = streamed.finish();
			if (state.error) throw new EngineFailure(/memory|alloc/iu.test(state.error) ? 'oom' : 'failed', state.error.slice(0, 40));
			text = state.text;
			truncated = state.finishReason === 'length';
			progress({ phase: 'validating', tokens: state.tokens, itemsSoFar: state.itemsSoFar });
		} else {
			text = answerText(response.json);
			truncated = (response.json as { choices?: Array<{ finish_reason?: unknown }> } | null)?.choices?.[0]?.finish_reason === 'length';
			progress({ phase: 'validating', tokens: null, itemsSoFar: null });
		}
		if (text === null || !text.trim()) throw new EngineFailure('invalid_answer');
		const json = jsonFromText(text);
		// Not JSON (or cut off at the token limit): the model's answer cannot be read.
		if (json === null) throw new EngineFailure('parse_error', truncated ? 'length' : undefined);
		return json;
	} catch (error) {
		throw failureOf(error);
	}
}

/** Model names the server offers (`GET /models`), when it lists them. */
export async function listModels(target: Omit<OpenAiTarget, 'model'>, signal: AbortSignal = AbortSignal.timeout(15_000)): Promise<string[]> {
	try {
		const response = await engineRequest(`${target.baseUrl}/models`, target.policy, { headers: headers(target.key), signal, totalTimeoutMs: 15_000 });
		if (response.status < 200 || response.status >= 300) throw statusFailure(response);
		const data = (response.json as { data?: unknown; models?: unknown } | null);
		const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
		const names = list.map(entry => typeof entry === 'string' ? entry : (entry as { id?: unknown; name?: unknown })?.id ?? (entry as { name?: unknown })?.name)
			.filter((name): name is string => typeof name === 'string' && name.length > 0 && name.length <= 200)
			// Gemini lists "models/gemini-…"; the chat API takes the name without the prefix.
			.map(name => name.replace(/^models\//u, ''));
		return [...new Set(names)].sort((a, b) => a.localeCompare(b)).slice(0, 500);
	} catch (error) {
		throw failureOf(error);
	}
}

/** Where the configured service is and how to sign in; null fields when not configured. */
export function openAiTarget(row: EngineSettingsRow, box: SecretBox | null): { baseUrl: string | null; model: string | null; key: string | null; keyUnreadable: boolean; needsKey: boolean; sharedQueue: boolean; policy: EnginePolicy } {
	const preset = OPENAI_PRESET_DEFAULTS[(row.openaiPreset ?? 'custom') as OpenAiPreset] ?? OPENAI_PRESET_DEFAULTS.custom;
	const key = openKey(row, 'openaiKey', box);
	return {
		baseUrl: row.openaiBaseUrl ?? preset.baseUrl,
		model: row.openaiModel,
		key,
		keyUnreadable: row.openaiKey !== null && key === null,
		needsKey: preset.needsKey,
		// A model server of one's own (llama-server, Ollama) shares one queue; Gemini, OpenRouter and the like do not.
		sharedQueue: row.openaiPreset === 'llama_server' || row.openaiPreset === 'ollama',
		policy: { allowLoopback: row.allowLoopback }
	};
}

export function createOpenAiEngine(row: EngineSettingsRow, box: SecretBox | null): ReceiptEngine {
	const target = openAiTarget(row, box);
	return {
		id: 'openai',
		available() {
			if (target.keyUnreadable) return { ok: false, reason: 'key_unreadable' };
			if (!target.baseUrl || !target.model || (target.needsKey && !target.key)) return { ok: false, reason: 'not_configured' };
			return { ok: true };
		},
		extract(image, hints, signal, progress) {
			if (!target.baseUrl || !target.model) throw new EngineFailure('not_configured');
			return chatExtract({ baseUrl: target.baseUrl, model: target.model, key: target.key, policy: target.policy }, image, hints, signal, { progress, sharedQueue: target.sharedQueue });
		}
	};
}

registerEngine('openai', createOpenAiEngine);
