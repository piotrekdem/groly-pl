<script lang="ts">
	// Models of the local engine: catalog downloads with progress, the files found in
	// /app/data/models (verified or own), the chosen pair and deleting a file.
	import { onDestroy, onMount } from 'svelte';
	import {
		t, currentLang, receiptEngineModelDownloading, receiptEngineModelInfo, receiptEngineModelFailed, receiptEngineModelFree, receiptEngineModelDeleteConfirm
	} from '#lib/i18n.svelte';

	type CatalogEntry = { id: string; name: string; license: string; licenseUrl: string; minRamBytes: number; size: number; installed: boolean };
	type FileEntry = { name: string; size: number; role: 'model' | 'mmproj'; sha256: string | null; catalogId: string | null };
	type Download = { modelId: string; status: 'downloading' | 'verifying' | 'done' | 'failed' | 'cancelled'; received: number; total: number; error?: string } | null;
	type Overview = { catalog: CatalogEntry[]; files: FileEntry[]; download: Download; freeBytes: number | null };

	let { value = $bindable('') }: { value?: string } = $props();
	let overview = $state<Overview | null>(null);
	let busy = $state(false);
	let error = $state('');
	let askDelete = $state<string | null>(null);
	let timer: ReturnType<typeof setTimeout> | null = null;

	const size = (bytes: number) => {
		const gb = bytes / 1024 ** 3;
		const format = new Intl.NumberFormat(currentLang(), { maximumFractionDigits: gb >= 1 ? 1 : 0 });
		return gb >= 1 ? `${format.format(gb)} GB` : `${format.format(bytes / 1024 ** 2)} MB`;
	};
	const pair = $derived(value.split(':'));
	const models = $derived(overview?.files.filter(file => file.role === 'model') ?? []);
	const projectors = $derived(overview?.files.filter(file => file.role === 'mmproj') ?? []);
	const running = $derived(overview?.download?.status === 'downloading' || overview?.download?.status === 'verifying');

	function choose(model: string, mmproj: string) {
		value = model && mmproj ? `${model}:${mmproj}` : '';
	}

	async function load(hash = false) {
		try {
			const response = await fetch(`/api/admin/receipt-engine/models${hash ? '?hash=1' : ''}`);
			if (!response.ok) throw new Error();
			overview = await response.json();
			// A finished download chooses its pair on the server when none was chosen.
			if (!value && overview?.download?.status === 'done') {
				const entry = overview.files.filter(file => file.catalogId === overview?.download?.modelId);
				const model = entry.find(file => file.role === 'model');
				const mmproj = entry.find(file => file.role === 'mmproj');
				if (model && mmproj) choose(model.name, mmproj.name);
			}
		} catch { error = t.receipt_engine_error_network; }
		if (timer) clearTimeout(timer);
		timer = running ? setTimeout(() => void load(), 1000) : null;
	}

	async function act(url: string, init: RequestInit) {
		busy = true; error = '';
		try {
			const response = await fetch(url, init);
			const body = await response.json().catch(() => null);
			if (!response.ok) error = body?.error === 'not_enough_space' ? t.receipt_engine_model_no_space : receiptEngineModelFailed(String(body?.error ?? response.status));
		} catch { error = t.receipt_engine_error_network; }
		finally { busy = false; await load(); }
	}

	const download = (id: string) => act('/api/admin/receipt-engine/models/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
	const cancel = () => act('/api/admin/receipt-engine/models/download', { method: 'DELETE' });
	async function remove(name: string) {
		askDelete = null;
		if (pair.includes(name)) value = '';
		await act(`/api/admin/receipt-engine/models?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
	}

	onMount(() => void load());
	onDestroy(() => { if (timer) clearTimeout(timer); });
</script>

<section class="models" aria-labelledby="models-title" data-testid="local-models">
	<h2 id="models-title">{t.receipt_engine_models_title}</h2>
	{#if overview}
		{#each overview.catalog as entry, index (entry.id)}
			<div class="model-card">
				<div class="model-head"><b>{entry.name}</b>{#if index === 0}<span class="badge">{t.receipt_engine_model_recommended}</span>{/if}{#if entry.installed}<span class="badge">{t.receipt_engine_model_installed}</span>{/if}</div>
				<p class="hint">{receiptEngineModelInfo(size(entry.size), size(entry.minRamBytes), entry.license)}</p>
				{#if overview.download?.modelId === entry.id && running}
					<p class="hint">{overview.download.status === 'verifying' ? t.receipt_engine_model_verifying : receiptEngineModelDownloading(size(overview.download.received), size(overview.download.total))}</p>
					<div class="bar" aria-hidden="true"><span style="width: {Math.min(100, (overview.download.received / overview.download.total) * 100)}%"></span></div>
					<button type="button" class="secondary" onclick={cancel} disabled={busy}>{t.receipt_engine_model_cancel}</button>
				{:else if !entry.installed}
					<button type="button" class="secondary" onclick={() => download(entry.id)} disabled={busy || running} data-testid="model-download">{t.receipt_engine_model_download}</button>
				{/if}
				{#if overview.download?.modelId === entry.id && overview.download.status === 'failed'}<p class="error">{receiptEngineModelFailed(overview.download.error ?? 'failed')}</p>{/if}
				{#if overview.download?.modelId === entry.id && overview.download.status === 'cancelled'}<p class="hint">{t.receipt_engine_model_cancelled}</p>{/if}
			</div>
		{/each}
		{#if overview.freeBytes !== null}<p class="hint">{receiptEngineModelFree(size(overview.freeBytes))}</p>{/if}

		<h3>{t.receipt_engine_model_files}</h3>
		{#if !overview.files.length}<p class="hint">{t.receipt_engine_model_none}</p>
		{:else}
			<ul class="files">
				{#each overview.files as file (file.name)}
					<li>
						<span class="file-name">{file.name}</span>
						<small>{size(file.size)} · {file.catalogId ? t.receipt_engine_model_verified : t.receipt_engine_model_unverified}{file.sha256 ? ` · SHA-256 ${file.sha256.slice(0, 12)}…` : ''}</small>
						{#if askDelete === file.name}
							<span class="confirm">{receiptEngineModelDeleteConfirm(file.name)} <button type="button" class="danger" onclick={() => remove(file.name)}>{t.receipt_engine_model_delete_yes}</button></span>
						{:else}<button type="button" class="danger" onclick={() => askDelete = file.name}>{t.receipt_engine_model_delete}</button>{/if}
					</li>
				{/each}
			</ul>
			<label class="field"><span>{t.receipt_engine_model_pick_model}</span>
				<select value={pair[0] ?? ''} onchange={event => choose(event.currentTarget.value, pair[1] ?? '')}>
					<option value="">{t.receipt_engine_model_pick_none}</option>
					{#each models as file (file.name)}<option value={file.name}>{file.name}</option>{/each}
				</select>
			</label>
			<label class="field"><span>{t.receipt_engine_model_pick_mmproj}</span>
				<select value={pair[1] ?? ''} onchange={event => choose(pair[0] ?? '', event.currentTarget.value)}>
					<option value="">{t.receipt_engine_model_pick_none}</option>
					{#each projectors as file (file.name)}<option value={file.name}>{file.name}</option>{/each}
				</select>
			</label>
		{/if}
		<button type="button" class="link" onclick={() => load(true)}>{t.receipt_engine_model_refresh}</button>
		<p class="hint">{t.receipt_engine_model_manual_hint}</p>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</section>

<style>
	.models { margin-top: 14px; padding: 12px; border: 1px solid var(--bubble-container-border, var(--color-outline)); border-radius: 16px; background: var(--bubble-container-bg, var(--color-surface)); display: grid; gap: 8px; }
	h2 { font-size: 14px; font-weight: 650; color: var(--color-on-surface); }
	h3 { font-size: 13px; font-weight: 650; margin-top: 4px; color: var(--color-on-surface); }
	.model-card { display: grid; gap: 6px; padding: 10px; border-radius: 12px; background: var(--color-surface); border: 1px solid var(--color-outline); }
	.model-head { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 13.5px; }
	.badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--color-surface-container); color: var(--color-primary); }
	.hint { font-size: 12px; color: var(--color-on-surface-variant); }
	.error { font-size: 12.5px; color: var(--color-error); }
	.bar { height: 6px; border-radius: 999px; background: var(--color-surface-container); overflow: hidden; }
	.bar span { display: block; height: 100%; background: var(--color-primary); }
	.secondary { justify-self: start; min-height: 40px; padding: 0 14px; border-radius: 12px; font-size: 13.5px; font-weight: 650; background: var(--color-surface-container); color: var(--color-primary); }
	.secondary:disabled { opacity: .55; }
	.files { display: grid; gap: 6px; font-size: 12.5px; }
	.files li { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; align-items: center; }
	.files small { grid-column: 1; color: var(--color-on-surface-variant); }
	.file-name { word-break: break-all; }
	.danger { grid-row: 1 / span 2; grid-column: 2; font-weight: 600; color: var(--color-error); }
	.confirm { grid-column: 1 / -1; display: flex; gap: 8px; align-items: center; color: var(--color-on-surface); }
	.field { display: grid; gap: 4px; font-size: 12px; font-weight: 600; color: var(--color-on-surface-variant); }
	.field select { min-height: 40px; padding: 0 10px; border-radius: 10px; border: 1px solid var(--color-outline); background: var(--color-surface); color: var(--color-on-surface); font-size: 14px; font-weight: 400; }
	.link { justify-self: start; font-size: 12.5px; font-weight: 600; color: var(--color-primary); }
</style>
