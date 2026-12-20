import { describe, expect, it } from 'vitest';
import en from '../../messages/en.json';
import { errorMessageKey, formFromSettings, settingsBody, type PublicSettings } from './receiptEngineForm';

const saved: PublicSettings = {
	engine: 'openai', mode: 'when_needed', consent: true, azureEndpoint: null, azureKey: { mask: null, setAt: null, unreadable: false },
	openaiPreset: 'gemini', openaiBaseUrl: null, openaiModel: 'gemini-flash', openaiKey: { mask: '••••wxyz', setAt: 1, unreadable: false },
	allowLoopback: false, monthlyLimit: 500, userDailyLimit: null, localProcessMode: 'on_demand', localModel: null
};

describe('receipt engine form', () => {
	it('starts from the saved settings, the preset address and empty key fields', () => {
		const form = formFromSettings(saved);
		expect(form).toMatchObject({ engine: 'openai', openaiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', openaiKey: '', monthlyLimit: '500', userDailyLimit: '' });
		expect(formFromSettings(saved, 'azure').engine).toBe('azure');
	});

	it('sends a key only when typed, and removes it only when asked', () => {
		const form = formFromSettings(saved);
		let result = settingsBody(form);
		expect(result.ok && result.body).toMatchObject({ engine: 'openai', monthlyLimit: 500, userDailyLimit: null, openaiModel: 'gemini-flash' });
		expect(result.ok && 'openaiKey' in result.body).toBe(false);
		result = settingsBody({ ...form, openaiKey: ' new-key ' });
		expect(result.ok && result.body.openaiKey).toBe('new-key');
		result = settingsBody({ ...form, openaiKey: 'x', removeOpenaiKey: true });
		expect(result.ok && result.body).toMatchObject({ removeKeys: ['openaiKey'] });
		expect(result.ok && 'openaiKey' in result.body).toBe(false);
	});

	it('refuses limits that are not whole positive numbers', () => {
		expect(settingsBody({ ...formFromSettings(saved), monthlyLimit: '1.5' })).toEqual({ ok: false, field: 'monthlyLimit' });
		expect(settingsBody({ ...formFromSettings(saved), userDailyLimit: '0' })).toEqual({ ok: false, field: 'userDailyLimit' });
		expect(settingsBody({ ...formFromSettings(saved), localThreads: '0' })).toEqual({ ok: false, field: 'localThreads' });
		expect(settingsBody({ ...formFromSettings(saved), localThreads: '99' })).toEqual({ ok: false, field: 'localThreads' });
		expect(settingsBody({ ...formFromSettings(saved, null, 3) })).toMatchObject({ ok: true, body: { localThreads: 3 } });
		expect(settingsBody({ ...formFromSettings(saved), localThreads: ' ' })).toMatchObject({ ok: true, body: { localThreads: null } });
	});

	it('maps every error code to an existing message', () => {
		const messages = en as Record<string, string>;
		for (const code of ['consent_required', 'blocked_address', 'odd_address', 'loopback_not_allowed', 'http_needs_private', 'dns_failed', 'refused', 'rate_limited',
			'timeout', 'not_configured', 'network', 'invalid_answer', 'key_unreadable', 'busy', 'parse_error', 'oom', 'something_new', null]) {
			expect(messages[errorMessageKey(code).key], String(code)).toBeTruthy();
		}
		expect(errorMessageKey('something_new')).toEqual({ key: 'receipt_engine_error_generic', code: 'something_new' });
	});
});
