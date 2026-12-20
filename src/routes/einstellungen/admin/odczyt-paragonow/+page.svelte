<script lang="ts">
	// Settings → Administration → Receipt reading: the engine (four cards), when it is
	// used, its address and key (shown as a mask only), consent, limits, a test on the
	// built-in synthetic receipt, the encryption key and the change log. Every request
	// goes to endpoints that check adminGuard on the server.
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import AppHeader from '#lib/components/AppHeader.svelte';
	import AppBottomNav from '#lib/components/AppBottomNav.svelte';
	import EngineCards from '#lib/components/receiptEngine/EngineCards.svelte';
	import LocalModels from '#lib/components/receiptEngine/LocalModels.svelte';
	import EngineProgress from '#lib/components/receiptEngine/EngineProgress.svelte';
	import EngineHelp from '#lib/components/receiptEngine/EngineHelp.svelte';
	import { t, currentLang, receiptEngineKeySaved, receiptEngineUsage, receiptEngineTestResult, receiptEngineErrorGeneric, receiptEngineThreadsHint } from '#lib/i18n.svelte';
	import { jobProgress, type EngineJobProgress } from '#lib/receipts/engineJob';
	import { PRESET_URLS, SENDING, errorMessageKey, formFromSettings, settingsBody, type OpenAiPreset, type PublicSettings } from '#lib/receiptEngineForm';

	let { data } = $props();
	const messages = t as unknown as Record<string, string>;
	// The page edits its own copy; later changes come from the API answers.
	const initial = untrack(() => data);
	let settings = $state<PublicSettings>(initial.settings as PublicSettings);
	let threads = $state(initial.threads as { value: number | null; default: number });
	let form = $state(formFromSettings(initial.settings as PublicSettings, initial.engine, initial.threads.value));
	let usage = $state(initial.usage as Record<string, { requests: number }>);
	let audit = $state(initial.audit);
	let local = $state(initial.local as { state: 'off' | 'loading' | 'ready' | 'failed' });
	let saving = $state(false);
	let status = $state<{ ok: boolean; text: string } | null>(null);
	let testing = $state(false);
	let testResult = $state<{ ok: boolean; text: string; total?: boolean } | null>(null);
	let testProgress = $state<EngineJobProgress | null>(null);
	let models = $state<string[]>([]);
	let modelsError = $state(false);
	let rotateAsk = $state(false);
	let rotateStatus = $state<{ ok: boolean; text: string } | null>(null);

	const PRESETS: OpenAiPreset[] = ['gemini', 'openrouter', 'ollama', 'llama_server', 'custom'];
	const sending = $derived(SENDING.includes(form.engine));
	const usedNow = $derived(usage[form.engine]?.requests ?? 0);
	const dirtyEngine = $derived(form.engine !== settings.engine);
	const errorText = (code: string | null | undefined, field?: string) => {
		const mapped = errorMessageKey(code);
		const text = mapped.code ? receiptEngineErrorGeneric(mapped.code) : messages[mapped.key];
		return field && mapped.key === 'receipt_engine_error_invalid_settings' ? `${text} (${field})` : text;
	};
	const when = (at: number) => new Intl.DateTimeFormat(currentLang(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(at));

	function choosePreset(preset: OpenAiPreset) {
		const previous = PRESET_URLS[form.openaiPreset];
		form.openaiPreset = preset;
		// The address follows the preset unless the admin typed their own.
		if (!form.openaiBaseUrl || form.openaiBaseUrl === previous) form.openaiBaseUrl = PRESET_URLS[preset];
	}

	async function reload() {
		const response = await fetch('/api/admin/receipt-engine');
		if (!response.ok) return;
		const body = await response.json();
		settings = body.settings; usage = body.usage; audit = body.audit; if (body.local) local = body.local; if (body.threads) threads = body.threads;
	}

	async function save() {
		const built = settingsBody(form);
		if (!built.ok) { status = { ok: false, text: errorText('invalid_settings', built.field) }; return; }
		saving = true; status = null;
		try {
			const response = await fetch('/api/admin/receipt-engine', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(built.body) });
			const body = await response.json().catch(() => null);
			if (!response.ok) { status = { ok: false, text: errorText(body?.error, body?.field) }; return; }
			settings = body.settings;
			if (body.threads) threads = body.threads;
			form = formFromSettings(body.settings, null, body.threads?.value ?? null);
			status = { ok: true, text: t.receipt_engine_saved };
			await reload();
		} catch { status = { ok: false, text: t.receipt_engine_error_network }; }
		finally { saving = false; }
	}

	/** The test runs as a job (a slow CPU may need minutes): asked for every 1.5 s with its progress. */
	async function testJob(job: string): Promise<Record<string, any> | null> {
		for (;;) {
			await new Promise(resolve => setTimeout(resolve, 1500));
			const response = await fetch(`/api/admin/receipt-engine/test?job=${encodeURIComponent(job)}`);
			const view = await response.json().catch(() => null);
			if (!response.ok || !view) return null;
			if (view.status !== 'running') return view.status === 'done' ? view.result : { ok: false, error: view.reason ?? 'failed' };
			testProgress = jobProgress(view) ?? testProgress;
		}
	}

	async function test() {
		testing = true; testResult = null; testProgress = null;
		try {
			const response = await fetch('/api/admin/receipt-engine/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: form.engine }) });
			const started = await response.json().catch(() => null);
			const body = response.ok && typeof started?.job === 'string' ? await testJob(started.job) : started;
			if (!response.ok || !body?.ok) { testResult = { ok: false, text: errorText(body?.error) }; await reload(); return; }
			const seconds = new Intl.NumberFormat(currentLang(), { maximumFractionDigits: 1 }).format(body.durationMs / 1000);
			testResult = { ok: true, text: receiptEngineTestResult(seconds, body.itemsMatched, body.expectedItems), total: body.totalMatches };
			await reload();
		} catch { testResult = { ok: false, text: t.receipt_engine_error_network }; }
		finally { testing = false; testProgress = null; }
	}

	async function loadModels() {
		modelsError = false;
		try {
			const response = await fetch('/api/admin/receipt-engine/openai-models');
			const body = await response.json().catch(() => null);
			if (!response.ok || !Array.isArray(body?.models)) { modelsError = true; return; }
			models = body.models;
		} catch { modelsError = true; }
	}

	async function rotate() {
		rotateAsk = false; rotateStatus = null;
		try {
			const response = await fetch('/api/admin/receipt-engine/rotate-key', { method: 'POST' });
			const body = await response.json().catch(() => null);
			rotateStatus = response.ok ? { ok: true, text: t.receipt_engine_rotated } : { ok: false, text: body?.error === 'secret_key_from_env' ? t.receipt_engine_rotate_env : errorText(body?.error) };
			await reload();
		} catch { rotateStatus = { ok: false, text: t.receipt_engine_error_network }; }
	}
</script>

<div class="h-[100dvh] flex flex-col overflow-hidden" style="background-color: var(--color-bg)">
	<AppHeader title={t.receipt_engine_panel_title} eyebrow={t.admin_page_title} onMenuOpen={() => {}} onBack={() => goto('/einstellungen/admin')} />
	<div class="engine-content flex-1 overflow-y-auto px-4">
		<h1 class="sr-only">{t.receipt_engine_panel_title}</h1>
		<EngineCards bind:selected={form.engine} memory={data.memory} />

		{#if form.engine !== 'tesseract'}
			<section class="engine-section" aria-labelledby="engine-mode">
				<h2 id="engine-mode">{t.receipt_engine_mode_title}</h2>
				<label class="engine-option"><input type="radio" name="engine-mode" value="when_needed" bind:group={form.mode} /><span><b>{t.receipt_engine_mode_when_needed}</b><small>{t.receipt_engine_mode_when_needed_hint}</small></span></label>
				<label class="engine-option"><input type="radio" name="engine-mode" value="always" bind:group={form.mode} /><span><b>{t.receipt_engine_mode_always}</b><small>{t.receipt_engine_mode_always_hint}</small></span></label>
			</section>
		{/if}

		{#if form.engine === 'local_model'}
			<section class="engine-section" aria-labelledby="engine-process" data-testid="engine-process">
				<h2 id="engine-process">{t.receipt_engine_process_title}</h2>
				<label class="engine-option"><input type="radio" name="engine-process" value="on_demand" bind:group={form.localProcessMode} /><span><b>{t.receipt_engine_process_on_demand}</b><small>{t.receipt_engine_process_on_demand_hint}</small></span></label>
				<label class="engine-option"><input type="radio" name="engine-process" value="always_on" bind:group={form.localProcessMode} /><span><b>{t.receipt_engine_process_always_on}</b><small>{t.receipt_engine_process_always_on_hint}</small></span></label>
				<label class="engine-field"><span>{t.receipt_engine_threads}</span><input inputmode="numeric" bind:value={form.localThreads} placeholder={String(threads.default)} data-testid="engine-threads" /></label>
				<p class="engine-hint">{receiptEngineThreadsHint(threads.default)}</p>
				<p class="engine-usage" data-testid="engine-local-state">{t.receipt_engine_local_state}: <b>{messages[`receipt_engine_local_state_${local.state}`]}</b></p>
			</section>
			<LocalModels bind:value={form.localModel} />
		{/if}

		{#if form.engine === 'azure'}
			<section class="engine-section" aria-labelledby="engine-azure">
				<h2 id="engine-azure">{t.receipt_engine_card_azure_title}</h2>
				<EngineHelp engine="azure" />
				<label class="engine-field"><span>{t.receipt_engine_azure_endpoint}</span><input type="url" bind:value={form.azureEndpoint} placeholder="https://….cognitiveservices.azure.com" autocomplete="off" /></label>
				{@render keyField('azure', settings.azureKey)}
			</section>
		{/if}

		{#if form.engine === 'openai'}
			<section class="engine-section" aria-labelledby="engine-openai">
				<h2 id="engine-openai">{t.receipt_engine_card_openai_title}</h2>
				<EngineHelp engine="openai" preset={form.openaiPreset} />
				<label class="engine-field"><span>{t.receipt_engine_openai_preset}</span>
					<select value={form.openaiPreset} onchange={event => choosePreset(event.currentTarget.value as OpenAiPreset)}>
						{#each PRESETS as preset (preset)}<option value={preset}>{messages[`receipt_engine_preset_${preset}`]}</option>{/each}
					</select>
				</label>
				<label class="engine-field"><span>{t.receipt_engine_openai_base_url}</span><input type="url" bind:value={form.openaiBaseUrl} autocomplete="off" /></label>
				<label class="engine-field"><span>{t.receipt_engine_openai_model}</span><input bind:value={form.openaiModel} list="engine-models" autocomplete="off" /></label>
				<datalist id="engine-models">{#each models as model (model)}<option value={model}></option>{/each}</datalist>
				<button type="button" class="engine-link" onclick={loadModels}>{t.receipt_engine_models_load}</button>
				{#if modelsError}<p class="engine-error">{t.receipt_engine_models_failed}</p>{/if}
				{@render keyField('openai', settings.openaiKey)}
				<label class="engine-check"><input type="checkbox" bind:checked={form.allowLoopback} /><span>{t.receipt_engine_allow_loopback}</span></label>
				{#if form.allowLoopback}<p class="engine-warn">{t.receipt_engine_allow_loopback_warning}</p>{/if}
				<p class="engine-hint">{t.receipt_engine_loopback_hint}</p>
			</section>
		{/if}

		{#if sending}
			<section class="engine-section engine-consent" aria-label={t.receipt_engine_send_warning}>
				<p class="engine-warn">{t.receipt_engine_send_warning}</p>
				<label class="engine-check"><input type="checkbox" bind:checked={form.consent} data-testid="engine-consent" /><span>{form.engine === 'azure' ? t.receipt_engine_consent_azure : t.receipt_engine_consent_openai}</span></label>
			</section>
		{/if}

		{#if form.engine !== 'tesseract'}
			<section class="engine-section" aria-labelledby="engine-limits">
				<h2 id="engine-limits">{t.receipt_engine_limits_title}</h2>
				<div class="engine-grid">
					<label class="engine-field"><span>{t.receipt_engine_monthly_limit}</span><input inputmode="numeric" bind:value={form.monthlyLimit} placeholder={t.receipt_engine_limit_none} /></label>
					<label class="engine-field"><span>{t.receipt_engine_daily_limit}</span><input inputmode="numeric" bind:value={form.userDailyLimit} placeholder={t.receipt_engine_limit_none} /></label>
				</div>
				<p class="engine-usage">{receiptEngineUsage(usedNow, settings.monthlyLimit)}</p>
				{#if settings.monthlyLimit}<div class="engine-bar" aria-hidden="true"><span style="width: {Math.min(100, (usedNow / settings.monthlyLimit) * 100)}%"></span></div>{/if}
			</section>
		{/if}

		<div class="engine-actions">
			<button type="button" class="engine-primary" disabled={saving} onclick={save} data-testid="engine-save">{t.receipt_engine_save}</button>
			{#if form.engine !== 'tesseract'}
				<button type="button" class="engine-secondary" disabled={testing || dirtyEngine} onclick={test} data-testid="engine-test">{testing ? t.receipt_engine_testing : t.receipt_engine_test}</button>
			{/if}
		</div>
		{#if status}<p class={status.ok ? 'engine-ok' : 'engine-error'} role="status">{status.text}</p>{/if}
		{#if testing}<div class="mt-2"><EngineProgress progress={testProgress} expected={4} /></div>{/if}
		{#if form.engine !== 'tesseract'}<p class="engine-hint">{t.receipt_engine_test_hint}</p>{/if}
		{#if testResult}
			<p class={testResult.ok ? 'engine-ok' : 'engine-error'} role="status" data-testid="engine-test-result">
				{testResult.text}{#if testResult.ok} {testResult.total ? t.receipt_engine_test_total_ok : t.receipt_engine_test_total_wrong}{/if}
			</p>
		{/if}

		<section class="engine-section" aria-labelledby="engine-key">
			<h2 id="engine-key">{t.receipt_engine_rotate}</h2>
			{#if data.keyFromEnv}<p class="engine-hint">{t.receipt_engine_rotate_env}</p>
			{:else if rotateAsk}
				<p class="engine-hint">{t.receipt_engine_rotate_confirm}</p>
				<button type="button" class="engine-secondary" onclick={rotate}>{t.receipt_engine_rotate_yes}</button>
			{:else}<button type="button" class="engine-secondary" onclick={() => rotateAsk = true}>{t.receipt_engine_rotate}</button>{/if}
			{#if rotateStatus}<p class={rotateStatus.ok ? 'engine-ok' : 'engine-error'} role="status">{rotateStatus.text}</p>{/if}
		</section>

		<section class="engine-section" aria-labelledby="engine-audit">
			<h2 id="engine-audit">{t.receipt_engine_audit_title}</h2>
			{#if !audit.length}<p class="engine-hint">{t.receipt_engine_audit_empty}</p>
			{:else}
				<ul class="engine-audit">
					{#each audit as entry, index (index)}
						<li><span>{messages[`receipt_engine_audit_${entry.action}`] ?? entry.action}</span><time>{when(entry.createdAt)}</time>
							{#if entry.detail}<small>{Object.entries(entry.detail).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ')}</small>{/if}</li>
					{/each}
				</ul>
			{/if}
		</section>
	</div>
</div>
<AppBottomNav activeTab="none" />

{#snippet keyField(kind: 'azure' | 'openai', state: { mask: string | null; unreadable: boolean })}
	<label class="engine-field"><span>{t.receipt_engine_api_key}</span>
		{#if kind === 'azure'}<input type="password" bind:value={form.azureKey} autocomplete="new-password" />
		{:else}<input type="password" bind:value={form.openaiKey} autocomplete="new-password" />{/if}
	</label>
	{#if state.unreadable}<p class="engine-error">{t.receipt_engine_key_unreadable}</p>
	{:else if state.mask}
		<p class="engine-hint" data-testid="engine-key-mask">{receiptEngineKeySaved(state.mask)}</p>
		{#if kind === 'azure'}<label class="engine-check"><input type="checkbox" bind:checked={form.removeAzureKey} /><span>{t.receipt_engine_key_remove}</span></label>
		{:else}<label class="engine-check"><input type="checkbox" bind:checked={form.removeOpenaiKey} /><span>{t.receipt_engine_key_remove}</span></label>{/if}
	{/if}
{/snippet}

<style>
	.engine-content { padding-top: calc(env(safe-area-inset-top) + 6rem); padding-bottom: calc(env(safe-area-inset-bottom) + 8rem); }
	.engine-section { margin-top: 14px; padding: 12px; border: 1px solid var(--bubble-container-border, var(--color-outline)); border-radius: 16px; background: var(--bubble-container-bg, var(--color-surface)); display: grid; gap: 8px; }
	.engine-section h2 { font-size: 14px; font-weight: 650; color: var(--color-on-surface); }
	.engine-option { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; }
	.engine-option span { display: grid; gap: 2px; }
	.engine-option small, .engine-hint { font-size: 12px; color: var(--color-on-surface-variant); }
	.engine-field { display: grid; gap: 4px; font-size: 12px; font-weight: 600; color: var(--color-on-surface-variant); }
	.engine-field input, .engine-field select { min-height: 40px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--color-outline); background: var(--color-surface); color: var(--color-on-surface); font-size: 14px; font-weight: 400; }
	.engine-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
	.engine-check { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; }
	.engine-warn { font-size: 12.5px; font-weight: 600; color: #b45309; }
	.engine-error { font-size: 12.5px; color: var(--color-error); }
	.engine-ok { font-size: 12.5px; color: #15803d; }
	.engine-link { justify-self: start; font-size: 12.5px; font-weight: 600; color: var(--color-primary); }
	.engine-usage { font-size: 12.5px; color: var(--color-on-surface); }
	.engine-bar { height: 6px; border-radius: 999px; background: var(--color-surface-container); overflow: hidden; }
	.engine-bar span { display: block; height: 100%; background: var(--color-primary); }
	.engine-actions { display: flex; gap: 8px; margin-top: 14px; }
	.engine-primary, .engine-secondary { min-height: 44px; padding: 0 16px; border-radius: 14px; font-size: 14px; font-weight: 650; }
	.engine-primary { flex: 1; background: var(--color-primary); color: var(--color-on-primary); }
	.engine-secondary { background: var(--color-surface-container); color: var(--color-primary); }
	.engine-primary:disabled, .engine-secondary:disabled { opacity: .55; }
	.engine-audit { display: grid; gap: 6px; font-size: 12.5px; }
	.engine-audit li { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; }
	.engine-audit small { grid-column: 1 / -1; color: var(--color-on-surface-variant); word-break: break-word; }
	.engine-audit time { color: var(--color-on-surface-variant); }
</style>
