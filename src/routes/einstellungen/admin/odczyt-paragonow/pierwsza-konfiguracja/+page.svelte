<script lang="ts">
	// First setup of receipt reading: the basic engine is selected, so one click on
	// "Continue" finishes it. Any other engine continues in the receipt reading panel.
	import { untrack } from 'svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import AppHeader from '#lib/components/AppHeader.svelte';
	import EngineCards from '#lib/components/receiptEngine/EngineCards.svelte';
	import EngineHelp from '#lib/components/receiptEngine/EngineHelp.svelte';
	import { t } from '#lib/i18n.svelte';
	import { errorMessageKey } from '#lib/receiptEngineForm';

	let { data } = $props();
	let selected = $state(untrack(() => data.engine));
	let busy = $state(false);
	let error = $state('');
	const messages = t as unknown as Record<string, string>;

	async function proceed() {
		busy = true; error = '';
		try {
			const response = await fetch('/api/admin/receipt-engine/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine: selected }) });
			const body = await response.json().catch(() => null);
			if (!response.ok) { error = messages[errorMessageKey(body?.error).key]; return; }
			await invalidateAll();
			await goto(body.next);
		} catch { error = messages.receipt_engine_error_network; }
		finally { busy = false; }
	}
</script>

<div class="h-[100dvh] flex flex-col overflow-hidden" style="background-color: var(--color-bg)">
	<AppHeader title={t.receipt_engine_setup_title} eyebrow={t.admin_page_title} onMenuOpen={() => {}} onBack={() => goto('/einstellungen/admin')} />
	<div class="setup-content flex-1 overflow-y-auto px-4">
		<h1 class="setup-title">{t.receipt_engine_setup_title}</h1>
		<p class="setup-intro">{t.receipt_engine_setup_intro}</p>
		<EngineCards bind:selected memory={data.memory} name="setup-engine" />
		<div class="setup-help"><EngineHelp engine={selected} /></div>
		{#if error}<p class="setup-error" role="alert">{error}</p>{/if}
	</div>
	<div class="setup-footer">
		<button type="button" data-testid="setup-continue" disabled={busy} onclick={proceed}>{t.receipt_engine_setup_continue}</button>
	</div>
</div>

<style>
	.setup-content { padding-top: calc(env(safe-area-inset-top) + 6rem); padding-bottom: calc(env(safe-area-inset-bottom) + 8rem); }
	.setup-title { font-size: 18px; font-weight: 700; color: var(--color-on-surface); }
	.setup-intro { margin: 6px 0 14px; font-size: 13px; color: var(--color-on-surface-variant); }
	.setup-help { margin-top: 12px; }
	.setup-error { margin-top: 10px; font-size: 13px; color: var(--color-error); }
	.setup-footer { position: fixed; inset: auto 0 0 0; padding: 12px 16px calc(env(safe-area-inset-bottom) + 12px); background: var(--color-bg); }
	.setup-footer button { width: 100%; min-height: 48px; border-radius: 16px; font-weight: 650; background: var(--color-primary); color: var(--color-on-primary); }
	.setup-footer button:disabled { opacity: .6; }
</style>
