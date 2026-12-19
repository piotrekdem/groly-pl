<script lang="ts">
	// Purchase history from a GDPR art. 20 data export (CSV or JSON). The file is
	// read only in this browser; the person maps the columns and checks a preview,
	// and only the receipts they confirm are saved through the receipts API.
	// Nothing is sent to the shop: the request template is copied and sent by the person.
	import {
		t, shoppingPortabilityRows, shoppingPortabilityTruncated, shoppingPortabilityMissing, shoppingPortabilitySummary, shoppingPortabilitySkippedRow,
		shoppingPortabilityMore, shoppingPortabilitySave, shoppingPortabilitySaving, shoppingPortabilityReport, currentLang
	} from '#lib/i18n.svelte';
	import { shoppingErrorText } from '#lib/shoppingErrors';
	import { formatMoney } from '#lib/shoppingMoney';
	import {
		MAX_PORTABLE_BYTES, MAX_PORTABLE_ROWS, PORTABLE_FIELDS, PortabilityError, buildPreview, guessMapping, missingFields, portablePayload, readPortableFile,
		type PortableField, type PortableMapping, type PortableTable, type SkipReason
	} from '#lib/receipts/portability';
	import type { StoredReceipt } from '#lib/receipts/scanDraft';

	let { receipts, fallbackCurrency, onImported }: {
		receipts: StoredReceipt[];
		fallbackCurrency: 'PLN' | 'EUR';
		onImported?: () => void;
	} = $props();

	const PREVIEW_RECEIPTS = 10;
	const PREVIEW_SKIPPED = 10;
	const messages = t as unknown as Record<string, string>;

	let table = $state<PortableTable | null>(null);
	let fileName = $state('');
	let mapping = $state<PortableMapping | null>(null);
	let currency = $state<'PLN' | 'EUR'>('PLN');
	let error = $state('');
	let saving = $state(false);
	let progress = $state({ done: 0, total: 0 });
	let report = $state<{ saved: number; duplicates: number; failed: number; errors: string[] } | null>(null);
	let copied = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	$effect.pre(() => { if (!table) currency = fallbackCurrency; });

	const fieldLabel: Record<PortableField, () => string> = {
		date: () => t.shopping_portability_field_date, time: () => t.shopping_portability_field_time, store: () => t.shopping_portability_field_store,
		receiptNumber: () => t.shopping_portability_field_receipt_number, name: () => t.shopping_portability_field_name, quantity: () => t.shopping_portability_field_quantity,
		unitPrice: () => t.shopping_portability_field_unit_price, lineTotal: () => t.shopping_portability_field_line_total, discount: () => t.shopping_portability_field_discount,
		currency: () => t.shopping_portability_field_currency, unit: () => t.shopping_portability_field_unit, barcode: () => t.shopping_portability_field_barcode
	};
	const reasonLabel: Record<SkipReason, () => string> = {
		date: () => t.shopping_portability_reason_date, name: () => t.shopping_portability_reason_name, price: () => t.shopping_portability_reason_price,
		quantity: () => t.shopping_portability_reason_quantity, currency: () => t.shopping_portability_reason_currency, too_many_items: () => t.shopping_portability_reason_too_many_items
	};

	const missing = $derived(mapping ? missingFields(mapping) : []);
	const preview = $derived(table && mapping && !missing.length ? buildPreview(table, mapping, { fallbackCurrency: currency, stored: receipts }) : null);
	const toSave = $derived(preview ? preview.receipts.filter(receipt => !receipt.duplicateOf) : []);
	const money = (value: number, code: string) => formatMoney(value, code, currentLang());

	async function onFile(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		error = '';
		report = null;
		if (file.size > MAX_PORTABLE_BYTES) {
			error = t.shopping_portability_error_too_large;
			return;
		}
		try {
			const read = readPortableFile(await file.text(), file.name);
			table = read;
			fileName = file.name;
			mapping = guessMapping(read.columns);
		} catch (cause) {
			table = null;
			mapping = null;
			const code = cause instanceof PortabilityError ? cause.code : 'unreadable';
			error = code === 'too_large' ? t.shopping_portability_error_too_large : code === 'empty' ? t.shopping_portability_error_empty : t.shopping_portability_error_unreadable;
		}
	}

	async function save() {
		if (!preview || saving) return;
		const queue = [...toSave];
		saving = true;
		error = '';
		progress = { done: 0, total: queue.length };
		const result = { saved: 0, duplicates: preview.receipts.length - queue.length, failed: 0, errors: [] as string[] };
		// One receipt at a time, in date order; each request is scoped to this account by the server.
		for (const receipt of queue) {
			try {
				const response = await fetch('/api/shopping-hub/receipts', {
					method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await portablePayload(receipt))
				});
				const body = await response.json().catch(() => null);
				if (!response.ok) { result.failed++; result.errors.push(`${receipt.date} ${receipt.storeName ?? ''}: ${shoppingErrorText(body, messages)}`); }
				else if (body?.duplicate) result.duplicates++;
				else result.saved++;
			} catch {
				result.failed++;
				result.errors.push(`${receipt.date} ${receipt.storeName ?? ''}: ${t.shopping_error_generic}`);
			}
			progress = { done: progress.done + 1, total: queue.length };
		}
		saving = false;
		report = result;
		table = null;
		mapping = null;
		if (result.saved) onImported?.();
	}

	function reset() {
		table = null;
		mapping = null;
		report = null;
		error = '';
		fileInput?.click();
	}

	async function copyTemplate() {
		try {
			await navigator.clipboard.writeText(t.shopping_portability_request_template);
			copied = true;
			setTimeout(() => { copied = false; }, 2500);
		} catch {
			copied = false;
		}
	}
</script>

<section class="port-card space-y-3 rounded-2xl p-4" aria-labelledby="portability-title">
	<div>
		<h2 id="portability-title" class="font-semibold">{t.shopping_portability_title}</h2>
		<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_portability_intro}</p>
	</div>

	{#if !table}
		<button type="button" class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-primary); border: 1px solid var(--color-outline-variant)" disabled={saving} onclick={() => fileInput?.click()}>
			{saving ? shoppingPortabilitySaving(progress.done, progress.total) : report ? t.shopping_portability_reset : t.shopping_portability_choose}
		</button>
	{/if}
	<input bind:this={fileInput} class="hidden" type="file" accept=".csv,.json,text/csv,application/json,text/plain" onchange={onFile} aria-label={t.shopping_portability_choose}/>
	{#if error}<p class="text-sm" role="alert" style="color: var(--color-error)">{error}</p>{/if}
	{#if report}
		<div class="rounded-xl p-3 text-sm" role="status" style="background: var(--color-surface)">
			<p class="font-semibold">{shoppingPortabilityReport(report.saved, report.duplicates, report.failed)}</p>
			{#each report.errors.slice(0, PREVIEW_SKIPPED) as message}<p class="text-xs" style="color: var(--color-error)">{message}</p>{/each}
		</div>
	{/if}

	{#if table && mapping}
		<p class="text-xs" style="color: var(--color-on-surface-variant)"><span class="font-medium">{fileName}</span> · {shoppingPortabilityRows(table.rows.length, table.columns.length)}</p>
		{#if table.truncated}<p class="text-xs" style="color: #b45309">{shoppingPortabilityTruncated(MAX_PORTABLE_ROWS)}</p>{/if}
		<div>
			<h3 class="text-sm font-semibold">{t.shopping_portability_mapping}</h3>
			<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_portability_mapping_hint}</p>
		</div>
		<div class="grid grid-cols-2 gap-2">
			{#each PORTABLE_FIELDS as field (field)}
				<div>
					<label class="mb-1 block text-xs font-medium" for="port-{field}">{fieldLabel[field]()}</label>
					<select id="port-{field}" class="port-input" bind:value={mapping[field]}>
						<option value="">{t.shopping_portability_not_mapped}</option>
						{#each table.columns as column (column)}<option value={column}>{column}</option>{/each}
					</select>
				</div>
			{/each}
			<div>
				<label class="mb-1 block text-xs font-medium" for="port-currency-default">{t.shopping_portability_currency_default}</label>
				<select id="port-currency-default" class="port-input" bind:value={currency}><option value="PLN">PLN</option><option value="EUR">EUR</option></select>
			</div>
		</div>
		{#if missing.length}
			<p class="text-sm" role="status" style="color: #b45309">{shoppingPortabilityMissing(missing.map(field => fieldLabel[field]()).join(', '))}</p>
		{:else if preview}
			<div class="space-y-2" aria-live="polite">
				<h3 class="text-sm font-semibold">{t.shopping_portability_preview}</h3>
				<p class="text-xs" data-testid="portability-summary">{shoppingPortabilitySummary(preview.receipts.length, preview.itemCount, preview.receipts.length - toSave.length, preview.skipped.length)}</p>
				<ol class="space-y-1">
					{#each preview.receipts.slice(0, PREVIEW_RECEIPTS) as receipt (receipt.key)}
						<li class="port-line rounded-xl px-3 py-2 text-xs">
							<p class="flex justify-between gap-2 font-medium"><span class="truncate">{receipt.date}{receipt.time ? ` ${receipt.time}` : ''} · {receipt.storeName ?? '—'}{receipt.receiptNumber ? ` · ${receipt.receiptNumber}` : ''}</span><span class="shrink-0">{money(receipt.total, receipt.currency)}</span></p>
							<p class="truncate" style="color: var(--color-on-surface-variant)">{receipt.items.map(item => item.name).join(', ')}</p>
							{#if receipt.duplicateOf}<p style="color: #b45309">{t.shopping_portability_duplicate}</p>{/if}
						</li>
					{/each}
				</ol>
				{#if preview.receipts.length > PREVIEW_RECEIPTS}<p class="text-xs">{shoppingPortabilityMore(preview.receipts.length - PREVIEW_RECEIPTS)}</p>{/if}
				{#if preview.skipped.length}
					<details class="text-xs">
						<summary>{t.shopping_portability_skipped}</summary>
						{#each preview.skipped.slice(0, PREVIEW_SKIPPED) as skip (skip.row)}<p>{shoppingPortabilitySkippedRow(skip.row, reasonLabel[skip.reason]())}</p>{/each}
						{#if preview.skipped.length > PREVIEW_SKIPPED}<p>{shoppingPortabilityMore(preview.skipped.length - PREVIEW_SKIPPED)}</p>{/if}
					</details>
				{/if}
				<div class="flex gap-2">
					<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={saving} onclick={reset}>{t.shopping_portability_reset}</button>
					<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !toSave.length} onclick={save}>
						{saving ? shoppingPortabilitySaving(progress.done, progress.total) : shoppingPortabilitySave(toSave.length)}
					</button>
				</div>
			</div>
		{/if}
	{/if}

	<details class="text-sm">
		<summary class="cursor-pointer font-medium">{t.shopping_portability_request_title}</summary>
		<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_portability_request_hint}</p>
		<textarea class="port-input mt-2 min-h-56 resize-y text-xs" readonly aria-label={t.shopping_portability_request_title} value={t.shopping_portability_request_template}></textarea>
		<button type="button" class="mt-2 rounded-xl px-4 py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-primary); border: 1px solid var(--color-outline-variant)" onclick={copyTemplate}>{copied ? t.shopping_portability_copied : t.shopping_portability_copy}</button>
	</details>
</section>

<style>
	.port-card{background:var(--color-surface-container)}
	.port-line{background:var(--color-surface);border:1px solid var(--color-outline-variant)}
	.port-input{width:100%;min-height:40px;border-radius:12px;padding:8px 10px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:13px}
	.port-input:focus{outline:2px solid var(--color-primary);outline-offset:1px}
</style>
