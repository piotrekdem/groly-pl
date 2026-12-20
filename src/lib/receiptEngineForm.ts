// The receipt engine form of the admin panel: from the saved public settings to the
// editable state and back to a PUT body. A key field left empty keeps the saved key.
export type EngineId = 'tesseract' | 'local_model' | 'azure' | 'openai';
export type OpenAiPreset = 'gemini' | 'openrouter' | 'ollama' | 'llama_server' | 'custom';
export type KeyState = { mask: string | null; setAt: number | null; unreadable: boolean };
export type PublicSettings = {
	engine: EngineId; mode: 'when_needed' | 'always'; consent: boolean;
	azureEndpoint: string | null; azureKey: KeyState;
	openaiPreset: OpenAiPreset | null; openaiBaseUrl: string | null; openaiModel: string | null; openaiKey: KeyState;
	allowLoopback: boolean; monthlyLimit: number | null; userDailyLimit: number | null;
	localProcessMode: 'on_demand' | 'always_on'; localModel: string | null;
};

export type EngineForm = {
	engine: EngineId; mode: 'when_needed' | 'always'; consent: boolean;
	azureEndpoint: string; azureKey: string; removeAzureKey: boolean;
	openaiPreset: OpenAiPreset; openaiBaseUrl: string; openaiModel: string; openaiKey: string; removeOpenaiKey: boolean;
	allowLoopback: boolean; monthlyLimit: string; userDailyLimit: string;
	localProcessMode: 'on_demand' | 'always_on'; localModel: string;
	/** CPU threads of the local model; empty: the server's default. */
	localThreads: string;
};

/** Addresses the presets start from (the server knows the same ones). */
export const PRESET_URLS: Record<OpenAiPreset, string> = {
	gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
	openrouter: 'https://openrouter.ai/api/v1',
	ollama: 'http://host.docker.internal:11434/v1',
	llama_server: 'http://host.docker.internal:8080/v1',
	custom: ''
};

export const SENDING: EngineId[] = ['azure', 'openai'];

export function formFromSettings(settings: PublicSettings, engine: EngineId | null = null, threads: number | null = null): EngineForm {
	const preset = settings.openaiPreset ?? 'custom';
	return {
		engine: engine ?? settings.engine, mode: settings.mode, consent: settings.consent,
		azureEndpoint: settings.azureEndpoint ?? '', azureKey: '', removeAzureKey: false,
		openaiPreset: preset, openaiBaseUrl: settings.openaiBaseUrl ?? PRESET_URLS[preset], openaiModel: settings.openaiModel ?? '', openaiKey: '', removeOpenaiKey: false,
		allowLoopback: settings.allowLoopback,
		monthlyLimit: settings.monthlyLimit === null ? '' : String(settings.monthlyLimit),
		userDailyLimit: settings.userDailyLimit === null ? '' : String(settings.userDailyLimit),
		localProcessMode: settings.localProcessMode, localModel: settings.localModel ?? '',
		localThreads: threads === null ? '' : String(threads)
	};
}

const limit = (text: string): number | null | undefined => {
	const value = text.trim();
	if (!value) return null;
	return /^\d{1,7}$/u.test(value) && Number(value) >= 1 ? Number(value) : undefined;
};

/** The PUT body, or the name of the first invalid field. */
export function settingsBody(form: EngineForm): { ok: true; body: Record<string, unknown> } | { ok: false; field: string } {
	const monthlyLimit = limit(form.monthlyLimit);
	if (monthlyLimit === undefined) return { ok: false, field: 'monthlyLimit' };
	const userDailyLimit = limit(form.userDailyLimit);
	if (userDailyLimit === undefined) return { ok: false, field: 'userDailyLimit' };
	const threadsText = form.localThreads.trim();
	const localThreads = threadsText ? (/^\d{1,2}$/u.test(threadsText) && Number(threadsText) >= 1 && Number(threadsText) <= 64 ? Number(threadsText) : undefined) : null;
	if (localThreads === undefined) return { ok: false, field: 'localThreads' };
	const removeKeys = [...(form.removeAzureKey ? ['azureKey'] : []), ...(form.removeOpenaiKey ? ['openaiKey'] : [])];
	return {
		ok: true,
		body: {
			engine: form.engine, mode: form.mode, consent: form.consent,
			azureEndpoint: form.azureEndpoint.trim() || null,
			openaiPreset: form.openaiPreset, openaiBaseUrl: form.openaiBaseUrl.trim() || null, openaiModel: form.openaiModel.trim() || null,
			allowLoopback: form.allowLoopback, monthlyLimit, userDailyLimit,
			localProcessMode: form.localProcessMode, localModel: form.localModel.trim() || null, localThreads,
			...(form.azureKey.trim() && !form.removeAzureKey ? { azureKey: form.azureKey.trim() } : {}),
			...(form.openaiKey.trim() && !form.removeOpenaiKey ? { openaiKey: form.openaiKey.trim() } : {}),
			...(removeKeys.length ? { removeKeys } : {})
		}
	};
}

const KNOWN_ERRORS = ['overloaded', 'consent_required', 'blocked_address', 'loopback_not_allowed', 'http_needs_private', 'dns_failed', 'invalid_settings',
	'refused', 'rate_limited', 'timeout', 'not_configured', 'network', 'invalid_answer', 'key_unreadable', 'busy', 'parse_error', 'oom'];

/** The message key for an API error code; unknown codes use the generic text with the code. */
export function errorMessageKey(code: string | null | undefined): { key: string; code?: string } {
	if (code === 'odd_address' || code === 'credentials_in_url' || code === 'url_invalid') return { key: 'receipt_engine_error_invalid_settings' };
	if (code === 'key_unreadable') return { key: 'receipt_engine_key_unreadable' };
	if (code && KNOWN_ERRORS.includes(code)) return { key: `receipt_engine_error_${code}` };
	return { key: 'receipt_engine_error_generic', code: code ?? 'failed' };
}
