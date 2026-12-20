// The AI step of "Uzupełnij brakujące tłumaczenia": used only when the administrator
// chose the managed llama-server or an OpenAI-compatible server for receipts, with the
// same consent, "keep my receipts local" choice and limits as receipt readings. One
// short request with the product name; the answer may hold only the missing keys.
import { existsSync } from 'node:fs';
import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
import { secretBox } from '#lib/server/secretBox';
import { externalService, userReceiptsLocalOnly } from '#lib/server/receiptEngines/externalService';
import { localModelFiles, localModelServer } from '#lib/server/receiptEngines/localModel';
import { localModelMemory } from '#lib/server/receiptEngines/memory';
import { engineRequest } from '#lib/server/receiptEngines/network';
import { answerText, headers, openAiTarget } from '#lib/server/receiptEngines/openaiCompatible';
import { jsonFromText } from '#lib/server/receiptEngines/schema';
import { readEngineSettings, recordUsage, withinLimits, SENDING_ENGINES } from '#lib/server/receiptEngines/settings';
import type { TranslationSource, Translator } from '#lib/server/productTranslations';

type Tx = any;
const LANGUAGE: Record<ProductNameLocale, string> = { pl: 'Polish', fr: 'French', en: 'English', de: 'German' };
const TIMEOUT_MS = 120_000;

/** The prompt and the expected keys, for one product. */
export function translationRequest(model: string, source: TranslationSource, missing: ProductNameLocale[]) {
	const keys = missing.map(locale => `"${locale}" (${LANGUAGE[locale]})`).join(', ');
	return {
		model, temperature: 0, max_tokens: 200,
		messages: [
			{ role: 'system', content: `You translate grocery product names for a shopping list. Answer with one JSON object only, with exactly these keys: ${keys}. Each value is the usual short name of the same product in that language, without brand, size or price, or null when unsure.` },
			{ role: 'user', content: `${LANGUAGE[source.locale]}: ${source.name.slice(0, 120)}` }
		]
	};
}

/** Only the asked keys, as short strings. */
export function readTranslationAnswer(text: string | null, missing: ProductNameLocale[]): Partial<Record<ProductNameLocale, string>> | null {
	const json = text ? jsonFromText(text) : null;
	if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
	const result: Partial<Record<ProductNameLocale, string>> = {};
	for (const locale of PRODUCT_NAME_LOCALES) {
		const value = (json as Record<string, unknown>)[locale];
		if (missing.includes(locale) && typeof value === 'string' && value.trim()) result[locale] = value.trim().slice(0, 80);
	}
	return result;
}

/** The translator the administrator's engine allows for this user, or null (the dictionary only). */
export function translatorFor(tx: Tx, userId: string): Translator | null {
	const row = readEngineSettings(tx);
	if (row.engine !== 'local_model' && row.engine !== 'openai') return null;
	if ((SENDING_ENGINES as readonly string[]).includes(row.engine) && !row.consentAt) return null;
	if (externalService(row) && userReceiptsLocalOnly(tx, userId)) return null;
	const count = (ok: boolean) => { try { recordUsage(tx, row.engine, userId, ok ? 'success' : 'failure'); } catch { /* usage only */ } };
	const allowed = () => withinLimits(tx, row, row.engine, userId).ok;
	if (row.engine === 'local_model') {
		const files = localModelFiles(row);
		if (!files || !existsSync(files.model) || !localModelMemory().enough) return null;
		return async (source, missing) => {
			if (!allowed()) return null;
			try {
				const answer = await localModelServer().use(files, target => engineRequest(`${target.baseUrl}/chat/completions`, { allowLoopback: true }, {
					method: 'POST', json: translationRequest('local', source, missing), headers: headers(target.key), totalTimeoutMs: TIMEOUT_MS
				}), AbortSignal.timeout(TIMEOUT_MS * 3));
				const names = answer.status >= 200 && answer.status < 300 ? readTranslationAnswer(answerText(answer.json), missing) : null;
				count(names !== null);
				return names;
			} catch { count(false); return null; }
		};
	}
	const target = openAiTarget(row, secretBox());
	if (target.keyUnreadable || !target.baseUrl || !target.model || (target.needsKey && !target.key)) return null;
	const { baseUrl, model, key, policy } = target;
	return async (source, missing) => {
		if (!allowed()) return null;
		try {
			const answer = await engineRequest(`${baseUrl}/chat/completions`, policy, { method: 'POST', json: translationRequest(model, source, missing), headers: headers(key), totalTimeoutMs: TIMEOUT_MS });
			const names = answer.status >= 200 && answer.status < 300 ? readTranslationAnswer(answerText(answer.json), missing) : null;
			count(names !== null);
			return names;
		} catch { count(false); return null; }
	};
}
