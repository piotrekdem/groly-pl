<script lang="ts">
	// Receipt scanning on /zakupy-ceny: photo -> local preparation and QR reading in the
	// browser -> local OCR on the app server -> editable preview -> one idempotent save.
	// A PDF e-receipt skips the photo steps: the server reads its text layer locally.
	import { onMount } from 'svelte';
	import {
		t, currentLang, shoppingScanCurrencyOther, shoppingScanItemsTotal, shoppingScanPaid, shoppingScanPrintedTotal, shoppingScanSimilar, shoppingScanDeposit
	} from '#lib/i18n.svelte';
	import { shoppingErrorText } from '#lib/shoppingErrors';
	import { formatMoney } from '#lib/shoppingMoney';
	import { displayDate } from '#lib/dateDisplay';
	import { prepareReceiptImage, type PreparedReceiptImage } from '#lib/receipts/imagePrep';
	import {
		NEW_PRODUCT, editableFromScan, editableTotal, totalDiffers, emptyLine, lineProblems, linePaid, newClientRequestId, savePayload, similarReceipts,
		type EditableReceipt, type ScanResponse, type StoredReceipt
	} from '#lib/receipts/scanDraft';

	type ProductOption = { id: string; label: string };
	type Saved = { receiptId: string; itemCount: number; duplicate: boolean };
	let { products, receipts, fallbackCurrency, active = $bindable(false), onSaved, shared = null }: {
		products: ProductOption[];
		receipts: StoredReceipt[];
		fallbackCurrency: 'PLN' | 'EUR';
		active?: boolean;
		onSaved: (saved: Saved) => void;
		/** A file or text shared to Groly from another app (read once it arrives). */
		shared?: { files: File[]; text: string | null } | null;
	} = $props();

	let available = $state<boolean | null>(null);
	let ocrAvailable = $state(false);
	let pdfAvailable = $state(false);
	let emailAvailable = $state(false);
	let phase = $state<'idle' | 'preparing' | 'reading' | 'preview' | 'saving'>('idle');
	let error = $state('');
	let receipt = $state<EditableReceipt | null>(null);
	let qrFound = $state(false);
	let showProblems = $state(false);
	// One key per open preview: a repeated click or a retry after a network error
	// returns the receipt saved first instead of creating a duplicate.
	let clientRequestId = '';
	let fileInput = $state<HTMLInputElement | null>(null);

	const messages = t as unknown as Record<string, string>;
	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const sortedProducts = $derived([...products].sort((a, b) => a.label.localeCompare(b.label, currentLang())));
	const similar = $derived(receipt ? similarReceipts(receipt, receipts) : []);
	const itemsTotal = $derived(receipt ? editableTotal(receipt) : 0);
	const otherCurrency = $derived(receipt?.detectedCurrency && receipt.detectedCurrency !== receipt.currency ? receipt.detectedCurrency : null);
	const viaLabel = (via: string | null) => via === 'barcode' ? t.shopping_scan_matched_barcode : via === 'name' ? t.shopping_scan_matched_name : via === 'alias' ? t.shopping_scan_matched_alias : '';

	$effect(() => { active = phase === 'preview' || phase === 'saving'; });

	onMount(async () => {
		try {
			const response = await fetch('/api/shopping-hub/ocr/status');
			const status = response.ok ? await response.json() : null;
			ocrAvailable = Boolean(status?.available);
			pdfAvailable = Boolean(status?.pdf);
			emailAvailable = Boolean(status?.email);
			available = ocrAvailable || pdfAvailable || emailAvailable;
		} catch {
			available = false;
		}
	});

	// Files the picker offers: photos when OCR runs here, PDF e-receipts when pdftotext does.
	// With PDF allowed the picker is not forced to the camera, so files can be chosen too.
	// Saved e-mails (.eml) and HTML e-receipts are read by plain local code on the server.
	const accept = $derived([
		...(ocrAvailable ? ['image/jpeg', 'image/png', 'image/*'] : []),
		...(pdfAvailable ? ['application/pdf', '.pdf'] : []),
		...(emailAvailable ? ['message/rfc822', '.eml', 'text/html', '.html', '.htm'] : [])
	].join(','));
	const isPdfFile = (file: File) => file.type === 'application/pdf' || /\.pdf$/iu.test(file.name);
	const isEmailFile = (file: File) => file.type === 'message/rfc822' || file.type === 'text/html' || /\.(?:eml|html?)$/iu.test(file.name);
	const PDF_MAX_BYTES = 8 * 1024 * 1024;

	async function onFile(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (file) await scanFile(file);
	}

	// A share is read once, as soon as the server says what it can read.
	let sharedTaken: typeof shared = null;
	$effect(() => {
		if (!shared || shared === sharedTaken || available === null || phase !== 'idle') return;
		sharedTaken = shared;
		if (shared.files[0]) void scanFile(shared.files[0]);
		else if (shared.text) void scanText(shared.text);
	});

	/** Receipt text shared from another app: read as lines on the server, addresses dropped. */
	async function scanText(text: string) {
		error = '';
		phase = 'reading';
		const form = new FormData();
		form.set('text', text);
		await sendScan(form, []);
	}

	async function scanFile(file: File) {
		error = '';
		const email = !isPdfFile(file) && isEmailFile(file);
		const pdf = isPdfFile(file) || email;
		if (pdf && file.size > PDF_MAX_BYTES) {
			error = t.shopping_error_image_too_large;
			return;
		}
		// A PDF or e-mail goes to the server as it is; it has no picture to prepare or QR to read here.
		let prepared: Pick<PreparedReceiptImage, 'blob' | 'qr'> = { blob: file, qr: [] };
		if (!pdf) {
			phase = 'preparing';
			try {
				prepared = await prepareReceiptImage(file);
			} catch {
				error = t.shopping_scan_photo_failed;
				phase = 'idle';
				return;
			}
		}
		phase = 'reading';
		const form = new FormData();
		// The server checks the content (%PDF- or JPEG/PNG), not the name or type.
		form.set('image', prepared.blob, email ? 'receipt.eml' : pdf ? 'receipt.pdf' : 'receipt.jpg');
		// A QR code tells the country before OCR: the right language data is loaded at once.
		const fiscal = prepared.qr.find(code => code.kind === 'pl_fiscal');
		const link = prepared.qr.find(code => code.kind === 'store_link');
		const country = fiscal ? 'PL' : link?.kind === 'store_link' ? link.country : null;
		if (country) form.set('country', country);
		await sendScan(form, prepared.qr);
	}

	async function sendScan(form: FormData, qr: PreparedReceiptImage['qr']) {
		const prepared = { qr };
		try {
			const response = await fetch('/api/shopping-hub/receipts/scan', { method: 'POST', body: form });
			const body = await response.json().catch(() => null);
			if (!response.ok) {
				error = shoppingErrorText(body, messages);
				phase = 'idle';
				return;
			}
			receipt = editableFromScan(body as ScanResponse, prepared.qr, fallbackCurrency);
			qrFound = prepared.qr.length > 0;
			clientRequestId = newClientRequestId();
			showProblems = false;
			phase = 'preview';
		} catch {
			error = t.shopping_error_generic;
			phase = 'idle';
		}
	}

	function discard() {
		receipt = null;
		error = '';
		phase = 'idle';
	}

	function removeLine(key: string) {
		if (!receipt) return;
		receipt.lines = receipt.lines.filter(line => line.key !== key);
	}

	async function save() {
		if (!receipt) return;
		const payload = savePayload(receipt, clientRequestId);
		if (!payload) {
			showProblems = true;
			error = receipt.lines.length ? t.shopping_scan_fix_lines : t.shopping_scan_no_items;
			return;
		}
		phase = 'saving';
		error = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
			});
			const body = await response.json().catch(() => null);
			if (!response.ok) {
				error = shoppingErrorText(body, messages);
				phase = 'preview';
				return;
			}
			receipt = null;
			phase = 'idle';
			onSaved({ receiptId: body.receiptId, itemCount: body.itemCount, duplicate: Boolean(body.duplicate) });
		} catch {
			error = t.shopping_error_generic;
			phase = 'preview';
		}
	}
</script>

{#if available !== null && phase !== 'preview' && phase !== 'saving'}
	<section class="scan-card rounded-2xl p-4" aria-busy={phase === 'preparing' || phase === 'reading'}>
		<button type="button" class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)"
			disabled={!available || phase !== 'idle'} onclick={() => fileInput?.click()}>
			{phase === 'preparing' ? t.shopping_scan_preparing : phase === 'reading' ? t.shopping_scan_reading : t.shopping_scan_button}
		</button>
		<input bind:this={fileInput} class="hidden" type="file" {accept} capture={pdfAvailable || emailAvailable ? undefined : 'environment'} onchange={onFile} aria-label={t.shopping_scan_button}/>
		<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{ocrAvailable && pdfAvailable ? t.shopping_scan_hint_pdf : ocrAvailable ? t.shopping_scan_hint : pdfAvailable ? t.shopping_scan_hint_pdf_only : emailAvailable ? t.shopping_scan_hint_email_only : t.shopping_scan_unavailable}</p>
		{#if error}<p class="mt-2 text-sm" role="alert" style="color: var(--color-error)">{error}</p>{/if}
	</section>
{/if}

{#if receipt && (phase === 'preview' || phase === 'saving')}
	<section class="scan-card space-y-3 rounded-2xl p-4" aria-labelledby="scan-preview-title">
		<div>
			<h2 id="scan-preview-title" class="font-semibold">{t.shopping_scan_preview_title}</h2>
			<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_scan_preview_hint}</p>
			{#if qrFound}<p class="mt-1 text-xs" style="color: var(--color-primary)">{t.shopping_scan_qr_found}</p>{/if}
		</div>
		<div class="grid grid-cols-[1fr_6rem] gap-2">
			<div><label class="mb-1 block text-xs font-medium" for="scan-store">{t.shopping_scan_store}</label><input id="scan-store" class="scan-input" bind:value={receipt.storeName} maxlength="100"/></div>
			<div><label class="mb-1 block text-xs font-medium" for="scan-currency">{t.shopping_currency_label}</label><select id="scan-currency" class="scan-input" bind:value={receipt.currency}><option value="PLN">PLN</option><option value="EUR">EUR</option></select></div>
		</div>
		{#if otherCurrency}<p class="text-xs" role="status" style="color: #b45309">{shoppingScanCurrencyOther(otherCurrency)}</p>{/if}
		<div class="grid grid-cols-2 gap-2">
			<div><label class="mb-1 block text-xs font-medium" for="scan-date">{t.shopping_hub_purchase_date}</label><input id="scan-date" class="scan-input" type="date" bind:value={receipt.date} required/></div>
			<div><label class="mb-1 block text-xs font-medium" for="scan-time">{t.shopping_hub_purchase_time}</label><input id="scan-time" class="scan-input" type="time" bind:value={receipt.time}/></div>
		</div>
		<div><label class="mb-1 block text-xs font-medium" for="scan-number">{t.shopping_scan_receipt_number}</label><input id="scan-number" class="scan-input" bind:value={receipt.receiptNumber} maxlength="64"/></div>
		{#each similar as match (match.id)}
			<p class="rounded-xl p-3 text-xs" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent)">
				{shoppingScanSimilar(displayDate(new Date(match.purchasedAt), { day: 'numeric', month: 'short', year: 'numeric' }, currentLang()), match.storeName ?? '—', match.total === null ? '—' : money(match.total, match.currency))}
			</p>
		{/each}

		{#if !receipt.lines.length}<p class="text-sm">{t.shopping_scan_no_items}</p>{/if}
		<ol class="space-y-2">
			{#each receipt.lines as line, index (line.key)}
				{@const problems = showProblems ? lineProblems(line) : []}
				{@const paid = linePaid(line)}
				<li class="scan-line rounded-xl p-3" class:scan-line-low={line.lowConfidence}>
					{#if line.lowConfidence}<p class="mb-2 text-xs font-semibold" style="color: #b45309">⚠ {t.shopping_scan_low_confidence}</p>{/if}
					<label class="mb-1 block text-xs font-medium" for="scan-name-{line.key}">{t.shopping_scan_item_name}</label>
					<input id="scan-name-{line.key}" class="scan-input" class:scan-invalid={problems.includes('name')} bind:value={line.name} maxlength="160"/>
					<div class="mt-2 grid grid-cols-3 gap-2">
						<div><label class="mb-1 block text-xs font-medium" for="scan-qty-{line.key}">{t.shopping_scan_quantity}{line.unit ? ` (${line.unit})` : ''}</label><input id="scan-qty-{line.key}" class="scan-input" class:scan-invalid={problems.includes('quantity')} inputmode="decimal" bind:value={line.quantity}/></div>
						<div><label class="mb-1 block text-xs font-medium" for="scan-gross-{line.key}">{t.shopping_scan_gross_price}</label><input id="scan-gross-{line.key}" class="scan-input" class:scan-invalid={problems.includes('price')} inputmode="decimal" bind:value={line.grossPrice}/></div>
						<div><label class="mb-1 block text-xs font-medium" for="scan-discount-{line.key}">{t.shopping_scan_discount}</label><input id="scan-discount-{line.key}" class="scan-input" class:scan-invalid={problems.includes('discount')} inputmode="decimal" bind:value={line.discount}/></div>
					</div>
					<label class="mt-2 mb-1 block text-xs font-medium" for="scan-product-{line.key}">{t.shopping_scan_product}</label>
					<select id="scan-product-{line.key}" class="scan-input" bind:value={line.productId} onchange={() => line.matchedVia = null}>
						<option value={NEW_PRODUCT}>{t.shopping_scan_new_product}</option>
						{#each sortedProducts as product (product.id)}<option value={product.id}>{product.label}</option>{/each}
					</select>
					<div class="mt-2 flex items-center justify-between gap-2 text-xs" style="color: var(--color-on-surface-variant)">
						<span>{paid === null ? '' : shoppingScanPaid(money(paid, receipt.currency))}{line.matchedVia ? ` · ${viaLabel(line.matchedVia)}` : ''}</span>
						<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="color: var(--color-error)" aria-label="{t.shopping_scan_remove_line} {index + 1}" onclick={() => removeLine(line.key)}>{t.shopping_scan_remove_line}</button>
					</div>
				</li>
			{/each}
		</ol>
		<button type="button" class="w-full rounded-xl py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-primary); border: 1px solid var(--color-outline-variant)" onclick={() => receipt!.lines.push(emptyLine())}>+ {t.shopping_scan_add_line}</button>

		<div class="text-sm">
			<p class="font-semibold">{shoppingScanItemsTotal(money(itemsTotal, receipt.currency))}</p>
			{#if receipt.deposit}
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingScanDeposit(money(receipt.deposit, receipt.currency))}</p>
			{/if}
			{#if receipt.total !== null}
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingScanPrintedTotal(money(receipt.total, receipt.currency))}</p>
				{#if totalDiffers(receipt)}<p class="text-xs" role="status" style="color: #b45309">{t.shopping_scan_total_differs}</p>{/if}
			{/if}
		</div>
		{#if error}<p class="text-sm" role="alert" style="color: var(--color-error)">{error}</p>{/if}
		<div class="flex gap-2">
			<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={phase === 'saving'} onclick={discard}>{t.shopping_scan_cancel}</button>
			<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={phase === 'saving'} onclick={save}>{phase === 'saving' ? '…' : t.shopping_scan_save}</button>
		</div>
	</section>
{/if}

<style>
	.scan-card{background:var(--color-surface-container)}
	.scan-line{background:var(--color-surface);border:1px solid var(--color-outline-variant)}
	.scan-line-low{border-color:#d97706;background:color-mix(in srgb,#d97706 7%,var(--color-surface))}
	.scan-input{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.scan-input:focus{outline:2px solid var(--color-primary);outline-offset:1px}
	.scan-invalid{border-color:var(--color-error);outline-color:var(--color-error)}
</style>
