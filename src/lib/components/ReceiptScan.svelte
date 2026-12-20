<script lang="ts">
	// Receipt scanning on /zakupy-ceny: photo -> local preparation and QR reading in the
	// browser -> local OCR on the app server -> editable preview -> one idempotent save.
	// A PDF e-receipt skips the photo steps: the server reads its text layer locally.
	import { onDestroy, onMount } from 'svelte';
	import {
		t, currentLang, shoppingScanCurrencyOther, shoppingScanGateCount, shoppingScanGateTotal, shoppingScanItemsTotal, shoppingScanPaid, shoppingScanPrintedTotal, shoppingScanSimilar, shoppingScanSimilarMatched, shoppingScanSuggest, shoppingScanDeposit,
		shoppingBatchProgress, shoppingBatchReport, shoppingBatchImportedItems, shoppingBatchTooMany, shoppingScanExternalNotice, shoppingScanLineMath, shoppingScanItemsCount, shoppingScanEngineWorse, shoppingScanSavedAs, shoppingCategoryConflict
	} from '#lib/i18n.svelte';
	import { shoppingErrorText } from '#lib/shoppingErrors';
	import { formatMoney } from '#lib/shoppingMoney';
	import { displayDate } from '#lib/dateDisplay';
	import { cropRows, prepareReceiptImage, type PreparedReceiptImage } from '#lib/receipts/imagePrep';
	import {
		NEW_PRODUCT, categoryQuestion, newProductName, editableFromScan, editableTotal, editableCount, lineEdited, lineGross, saveGate, totalDiffers, emptyLine, lineProblems, linePaid, lineStatus, takeSuggestion, newClientRequestId, savePayload, similarReceipts,
		type DuplicateField, type EditableLine, type EditableReceipt, type ScanResponse, type StoredReceipt
	} from '#lib/receipts/scanDraft';
	import { categoryLabel } from '#lib/productCategory';
	import EngineProgress from '#lib/components/receiptEngine/EngineProgress.svelte';
	import { engineDecision, fallbackReason, jobProgress, type EngineJobBody, type EngineJobProgress, type EngineQuality } from '#lib/receipts/engineJob';
	import { MAX_BATCH_FILES, batchReport, runBatch, type BatchEntry } from '#lib/receipts/batchImport';

	type ProductOption = { id: string; label: string; category?: string | null };
	type Saved = { receiptId: string; itemCount: number; duplicate: boolean; categoryConflicts?: CategoryConflict[] };
	type CategoryConflict = { line: number; productId: string; productName: string; current: string; proposed: string };
	let { products, receipts, fallbackCurrency, active = $bindable(false), onSaved, onImported, shared = null }: {
		products: ProductOption[];
		receipts: StoredReceipt[];
		fallbackCurrency: 'PLN' | 'EUR';
		active?: boolean;
		onSaved: (saved: Saved) => void;
		/** Receipts were saved from a multi-file import (the list should be reloaded). */
		onImported?: () => void;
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
	/** The prepared photo of the receipt in the preview (single scans only), for pictures of rows to check. */
	let photo: Blob | null = null;
	let crops = $state<Record<string, string>>({});
	let cropping = new Set<string>();
	let showProblems = $state(false);
	// Second click needed to save a receipt that does not add up (total or line count).
	let confirmGate = $state(false);
	// One key per open preview: a repeated click or a retry after a network error
	// returns the receipt saved first instead of creating a duplicate.
	let clientRequestId = '';
	let fileInput = $state<HTMLInputElement | null>(null);
	// Several files at once: read one after another, with a report at the end.
	let batch = $state<BatchEntry[] | null>(null);
	let batchRunning = $state(false);
	let batchStopped = $state(false);
	let stopRequested = false;
	// The batch entry whose draft is open in the preview.
	let reviewingKey = $state<string | null>(null);
	// A second, more accurate reading by the engine the admin chose (single scans only):
	// asked for every 2 s, it replaces an untouched preview or is offered after edits.
	let engineState = $state<'idle' | 'reading' | 'ready' | 'applied' | 'fallback' | 'worse' | 'previewing'>('idle');
	let engineReceipt = $state<EditableReceipt | null>(null);
	let engineProgress = $state<EngineJobProgress | null>(null);
	let engineReason = $state<string | null>(null);
	let engineQuality = $state<EngineQuality | null>(null);
	// The built-in draft while the user looks at a worse AI result, to go back to.
	let basicReceipt = $state<EditableReceipt | null>(null);
	// Items expected while the engine writes them: the printed count, else the built-in lines.
	let engineExpected = $state<number | null>(null);
	let engineTimer: ReturnType<typeof setTimeout> | null = null;
	let engineToken = 0;
	let pristine = '';
	// Whether photos may go to a service outside the home network (the admin's choice),
	// and whether this user asked to keep their receipts on the server.
	let engineNotice = $state<{ external: { provider: string } | null; localOnly: boolean } | null>(null);
	const photosLeave = $derived(Boolean(engineNotice?.external && !engineNotice.localOnly));

	const messages = t as unknown as Record<string, string>;
	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const sortedProducts = $derived([...products].sort((a, b) => a.label.localeCompare(b.label, currentLang())));
	const similar = $derived(receipt ? similarReceipts(receipt, receipts) : []);
	const MATCH_LABELS: Record<DuplicateField, () => string> = {
		receiptNumber: () => t.shopping_scan_match_receipt_number,
		date: () => t.shopping_scan_match_date,
		dateApprox: () => t.shopping_scan_match_date_approx,
		time: () => t.shopping_scan_match_time,
		count: () => t.shopping_scan_match_count,
		total: () => t.shopping_scan_match_total
	};
	const matchLabel = (field: DuplicateField) => MATCH_LABELS[field]();
	const itemsTotal = $derived(receipt ? editableTotal(receipt) : 0);
	const itemsCount = $derived(receipt ? editableCount(receipt) : { lines: 0, pieces: 0 });
	const gate = $derived(receipt ? saveGate(receipt) : null);
	// A fix that makes the receipt add up drops a pending confirmation.
	$effect(() => { if (!gate) confirmGate = false; });
	const otherCurrency = $derived(receipt?.detectedCurrency && receipt.detectedCurrency !== receipt.currency ? receipt.detectedCurrency : null);
	const report = $derived(batch ? batchReport(batch) : null);
	const batchDone = $derived(batch ? batch.filter(entry => entry.status !== 'waiting' && entry.status !== 'reading').length : 0);
	const statusLabel = (entry: BatchEntry) => entry.status === 'waiting' ? t.shopping_batch_status_waiting
		: entry.status === 'reading' ? t.shopping_batch_status_reading
		: entry.status === 'imported' ? shoppingBatchImportedItems(entry.itemCount ?? 0)
		: entry.status === 'duplicate' ? t.shopping_batch_status_duplicate
		: entry.status === 'review' ? (entry.review === 'total' ? t.shopping_batch_review_total : entry.review === 'count' ? t.shopping_batch_review_count : entry.review === 'low_confidence' ? t.shopping_batch_review_low_confidence : t.shopping_batch_review_lines)
		: entry.error || t.shopping_error_generic;
	const savedAsName = (line: EditableLine) => newProductName(line, currentLang());
	// The chosen product has another category than the receipt's department heading: the user decides.
	const lineCategoryQuestion = (line: EditableLine) => categoryQuestion(line, products.find(product => product.id === line.productId)?.category);
	const viaLabel = (via: string | null) => via === 'store_code' ? t.shopping_scan_matched_store_code : via === 'barcode' ? t.shopping_scan_matched_barcode : via === 'name' ? t.shopping_scan_matched_name : via === 'alias' ? t.shopping_scan_matched_alias : '';

	$effect(() => { active = phase === 'preview' || phase === 'saving'; });
	onDestroy(() => { engineToken++; if (engineTimer) clearTimeout(engineTimer); });

	onMount(async () => {
		try {
			const response = await fetch('/api/shopping-hub/receipts/engine');
			const body = response.ok ? await response.json() : null;
			if (body && typeof body === 'object') {
				const provider = typeof body.external?.provider === 'string' ? body.external.provider : null;
				engineNotice = { external: provider ? { provider } : null, localOnly: body.localOnly === true };
			}
		} catch { /* no line about engines */ }
	});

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
		const files = [...(input.files ?? [])];
		input.value = '';
		if (files.length > 1) await importMany(files);
		else if (files[0]) await scanFile(files[0]);
	}

	// A share is read once, as soon as the server says what it can read.
	let sharedTaken: typeof shared = null;
	$effect(() => {
		if (!shared || shared === sharedTaken || available === null || phase !== 'idle') return;
		sharedTaken = shared;
		if (shared.files.length > 1) void importMany(shared.files);
		else if (shared.files[0]) void scanFile(shared.files[0]);
		else if (shared.text) void scanText(shared.text);
	});

	type ReadResult = { ok: true; receipt: EditableReceipt; qr: PreparedReceiptImage['qr']; photo?: Blob; job?: string | null } | { ok: false; error: string };

	/** Receipt text shared from another app: read as lines on the server, addresses dropped. */
	async function scanText(text: string) {
		error = '';
		phase = 'reading';
		const form = new FormData();
		form.set('text', text);
		openPreview(await requestScan(form, []));
	}

	async function scanFile(file: File) {
		error = '';
		openPreview(await readFile(file, step => { phase = step; }, true));
	}

	function openPreview(result: ReadResult) {
		if (!result.ok) {
			error = result.error;
			phase = 'idle';
			return;
		}
		stopEngine();
		receipt = result.receipt;
		qrFound = result.qr.length > 0;
		photo = result.photo ?? null;
		crops = {};
		cropping = new Set();
		clientRequestId = newClientRequestId();
		showProblems = false;
		confirmGate = false;
		phase = 'preview';
		if (result.job) watchEngine(result.job, result.qr);
	}

	function stopEngine() {
		engineToken++;
		if (engineTimer) clearTimeout(engineTimer);
		engineTimer = null;
		engineState = 'idle';
		engineReceipt = null;
		engineProgress = null;
		engineReason = null;
		engineQuality = null;
		basicReceipt = null;
	}

	/** Asks for the engine job every 2 s until it is done, failed, or the preview closed. */
	function watchEngine(job: string, qr: PreparedReceiptImage['qr']) {
		const token = engineToken;
		pristine = JSON.stringify($state.snapshot(receipt));
		engineState = 'reading';
		engineProgress = null;
		engineExpected = receipt?.printedCount?.value ?? (receipt?.lines.length || null);
		const ask = async () => {
			let body: EngineJobBody = null;
			try {
				const response = await fetch(`/api/shopping-hub/receipts/scan/jobs/${encodeURIComponent(job)}`);
				body = response.ok ? await response.json() : { status: 'fallback' };
			} catch { body = null; }
			if (token !== engineToken || !receipt) return;
			if (!body || body.status === 'running') {
				engineProgress = jobProgress(body) ?? engineProgress;
				engineTimer = setTimeout(ask, 2000);
				return;
			}
			engineProgress = null;
			// Only a real edit by the user stops the preview from being replaced.
			const decision = engineDecision(body, JSON.stringify($state.snapshot(receipt)) === pristine);
			if (decision === 'fallback') { engineReason = fallbackReason(body); engineState = 'fallback'; return; }
			const next = editableFromScan({ draft: body.draft as ScanResponse['draft'], input: 'image' }, qr, fallbackCurrency);
			next.layout = receipt.layout ?? null;
			if (decision === 'apply') applyEngine(next);
			else if (decision === 'offer') { engineReceipt = next; engineState = 'ready'; }
			else { engineReceipt = next; engineQuality = body.quality ?? null; engineState = 'worse'; }
		};
		engineTimer = setTimeout(ask, 2000);
	}

	function applyEngine(next = engineReceipt) {
		if (!next) return;
		receipt = next;
		engineReceipt = null;
		crops = {};
		cropping = new Set();
		showProblems = false;
		confirmGate = false;
		engineState = 'applied';
	}

	/** Shows the worse AI result in the preview; the built-in draft is kept to go back to. */
	function previewWorse() {
		if (!engineReceipt || !receipt) return;
		basicReceipt = receipt;
		const next = engineReceipt;
		applyEngine(next);
		engineReceipt = null;
		engineState = 'previewing';
	}

	function restoreBasic() {
		if (!basicReceipt) return;
		const worse = receipt;
		receipt = basicReceipt;
		basicReceipt = null;
		engineReceipt = worse;
		crops = {};
		cropping = new Set();
		engineState = 'worse';
	}

	const differenceText = (value: number | null | undefined, currency: string) => value === null || value === undefined ? '—' : money(value, currency);

	/** One file to a draft: local photo preparation and QR reading, then the server reads it. */
	async function readFile(file: File, onStep: (step: 'preparing' | 'reading') => void = () => {}, keepPhoto = false): Promise<ReadResult> {
		const email = !isPdfFile(file) && isEmailFile(file);
		const pdf = isPdfFile(file) || email;
		if (pdf && file.size > PDF_MAX_BYTES) return { ok: false, error: t.shopping_error_image_too_large };
		// A PDF or e-mail goes to the server as it is; it has no picture to prepare or QR to read here.
		let prepared: Pick<PreparedReceiptImage, 'blob' | 'qr'> = { blob: file, qr: [] };
		if (!pdf) {
			onStep('preparing');
			try {
				prepared = await prepareReceiptImage(file);
			} catch {
				return { ok: false, error: t.shopping_scan_photo_failed };
			}
		}
		onStep('reading');
		const form = new FormData();
		// The server checks the content (%PDF-, JPEG/PNG, e-mail, HTML), not the name or type.
		form.set('image', prepared.blob, email ? 'receipt.eml' : pdf ? 'receipt.pdf' : 'receipt.jpg');
		// A QR code tells the country before OCR: the right language data is loaded at once.
		const fiscal = prepared.qr.find(code => code.kind === 'pl_fiscal');
		const link = prepared.qr.find(code => code.kind === 'store_link');
		const country = fiscal ? 'PL' : link?.kind === 'store_link' ? link.country : null;
		if (country) form.set('country', country);
		// Only an open preview asks for a more accurate reading; a multi-file import does not wait.
		if (keepPhoto && !pdf) form.set('poll', '1');
		const result = await requestScan(form, prepared.qr);
		return result.ok && keepPhoto && !pdf ? { ...result, photo: prepared.blob } : result;
	}

	async function requestScan(form: FormData, qr: PreparedReceiptImage['qr']): Promise<ReadResult> {
		try {
			const response = await fetch('/api/shopping-hub/receipts/scan', { method: 'POST', body: form });
			const body = await response.json().catch(() => null);
			if (!response.ok) return { ok: false, error: shoppingErrorText(body, messages) };
			return { ok: true, receipt: editableFromScan(body as ScanResponse, qr, fallbackCurrency), qr, job: typeof body?.job?.id === 'string' ? body.job.id : null };
		} catch {
			return { ok: false, error: t.shopping_error_generic };
		}
	}

	async function postReceipt(payload: NonNullable<ReturnType<typeof savePayload>>) {
		try {
			const response = await fetch('/api/shopping-hub/receipts', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
			});
			const body = await response.json().catch(() => null);
			if (!response.ok) return { ok: false as const, error: shoppingErrorText(body, messages) };
			return { ok: true as const, receiptId: String(body.receiptId), itemCount: Number(body.itemCount) || 0, duplicate: Boolean(body.duplicate),
				categoryConflicts: Array.isArray(body.categoryConflicts) ? body.categoryConflicts as CategoryConflict[] : [] };
		} catch {
			return { ok: false as const, error: t.shopping_error_generic };
		}
	}

	/** Several files: one at a time (the server OCR is never asked twice at once), then a report. */
	async function importMany(files: File[]) {
		error = '';
		if (files.length > MAX_BATCH_FILES) {
			error = shoppingBatchTooMany(MAX_BATCH_FILES);
			return;
		}
		batchRunning = true;
		batchStopped = false;
		stopRequested = false;
		reviewingKey = null;
		const entries = await runBatch(files, {
			scan: file => readFile(file),
			save: postReceipt,
			stored: receipts,
			fileName: file => file.name || '—',
			cancelled: () => stopRequested,
			onUpdate: next => { batch = next; }
		});
		batch = entries;
		batchStopped = stopRequested && entries.some(entry => entry.status === 'waiting');
		batchRunning = false;
		if (entries.some(entry => entry.status === 'imported')) onImported?.();
	}

	function review(entry: BatchEntry) {
		if (!entry.draft) return;
		reviewingKey = entry.key;
		error = '';
		openPreview({ ok: true, receipt: structuredClone($state.snapshot(entry.draft)) as EditableReceipt, qr: [] });
	}

	function closeBatch() {
		batch = null;
		batchStopped = false;
	}

	// Pictures of the rows to check (yellow, red), cut from the photo on this device.
	$effect(() => {
		if (!receipt || !photo) return;
		const wanted = receipt.lines.filter(line => line.box && lineStatus(line) !== 'ok' && !cropping.has(line.key));
		if (!wanted.length) return;
		for (const line of wanted) cropping.add(line.key);
		const source = photo;
		cropRows(source, wanted.map(line => line.box!)).then(urls => {
			if (photo !== source) return;
			crops = { ...crops, ...Object.fromEntries(wanted.map((line, index) => [line.key, urls[index]])) };
		}).catch(() => {});
	});

	function discard() {
		stopEngine();
		photo = null;
		receipt = null;
		reviewingKey = null;
		error = '';
		phase = 'idle';
	}

	function removeLine(key: string) {
		if (!receipt) return;
		receipt.lines = receipt.lines.filter(line => line.key !== key);
	}

	async function save(confirmed = false) {
		if (!receipt) return;
		if (gate && !confirmed) {
			confirmGate = true;
			return;
		}
		confirmGate = false;
		const payload = savePayload(receipt, clientRequestId);
		if (!payload) {
			showProblems = true;
			error = receipt.lines.length ? t.shopping_scan_fix_lines : t.shopping_scan_no_items;
			return;
		}
		phase = 'saving';
		error = '';
		const saved = await postReceipt(payload);
		if (!saved.ok) {
			error = saved.error;
			phase = 'preview';
			return;
		}
		stopEngine();
		receipt = null;
		photo = null;
		phase = 'idle';
		if (reviewingKey && batch) {
			// A draft from the multi-file report: the report stays open with this entry updated.
			const key = reviewingKey;
			batch = batch.map(entry => entry.key !== key ? entry : saved.duplicate
				? { ...entry, status: 'duplicate', receiptId: saved.receiptId, draft: undefined }
				: { ...entry, status: 'imported', receiptId: saved.receiptId, itemCount: saved.itemCount, draft: undefined, review: undefined, error: undefined });
			reviewingKey = null;
			onImported?.();
			return;
		}
		onSaved({ receiptId: saved.receiptId, itemCount: saved.itemCount, duplicate: saved.duplicate, categoryConflicts: saved.categoryConflicts });
	}
</script>

{#if available !== null && phase !== 'preview' && phase !== 'saving'}
	<section class="scan-card rounded-2xl p-4" aria-busy={phase === 'preparing' || phase === 'reading'}>
		<button type="button" class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)"
			disabled={!available || phase !== 'idle' || batchRunning} onclick={() => fileInput?.click()}>
			{batchRunning && batch ? shoppingBatchProgress(batchDone, batch.length) : phase === 'preparing' ? t.shopping_scan_preparing : phase === 'reading' ? t.shopping_scan_reading : t.shopping_scan_button}
		</button>
		<input bind:this={fileInput} class="hidden" type="file" multiple {accept} capture={pdfAvailable || emailAvailable ? undefined : 'environment'} onchange={onFile} aria-label={t.shopping_scan_button}/>
		<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{ocrAvailable && pdfAvailable ? (photosLeave ? t.shopping_scan_hint_pdf_external : t.shopping_scan_hint_pdf) : ocrAvailable ? (photosLeave ? t.shopping_scan_hint_external : t.shopping_scan_hint) : pdfAvailable ? t.shopping_scan_hint_pdf_only : emailAvailable ? t.shopping_scan_hint_email_only : t.shopping_scan_unavailable}</p>
		{#if available}<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_batch_hint}</p>{/if}
		{#if ocrAvailable && engineNotice?.external}
			{#if engineNotice.localOnly}
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)" data-testid="scan-local-only">{t.shopping_scan_local_only_notice}</p>
			{:else}
				<details class="mt-1 text-xs" style="color: var(--color-on-surface-variant)" data-testid="scan-external-notice">
					<summary class="cursor-pointer">{shoppingScanExternalNotice(engineNotice.external.provider)} <span style="color: var(--color-primary)">{t.shopping_scan_external_more}</span></summary>
					<p class="mt-1">{t.shopping_scan_external_explain}</p>
					<p class="mt-1"><a href="/einstellungen#paragony-lokalnie" style="color: var(--color-primary)">{t.shopping_scan_external_settings}</a></p>
				</details>
			{/if}
		{/if}
		{#if error}<p class="mt-2 text-sm" role="alert" style="color: var(--color-error)">{error}</p>{/if}
		{#if batch && report}
			<div class="mt-3 space-y-2" aria-live="polite">
				<h3 class="text-sm font-semibold">{t.shopping_batch_title}</h3>
				<ol class="space-y-1">
					{#each batch as entry (entry.key)}
						<li class="scan-line flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs" data-status={entry.status}>
							<span class="min-w-0 flex-1"><span class="block truncate font-medium">{entry.name}</span><span style="color: {entry.status === 'failed' ? 'var(--color-error)' : entry.status === 'review' || entry.status === 'duplicate' ? '#b45309' : 'var(--color-on-surface-variant)'}">{statusLabel(entry)}</span></span>
							{#if entry.draft && (entry.status === 'review' || entry.status === 'failed') && !batchRunning}
								<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="color: var(--color-primary)" onclick={() => review(entry)}>{t.shopping_batch_check}</button>
							{/if}
						</li>
					{/each}
				</ol>
				{#if batchRunning}
					<button type="button" class="w-full rounded-xl py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => { stopRequested = true; }}>{t.shopping_batch_stop}</button>
				{:else}
					<p class="text-sm font-semibold" role="status">{shoppingBatchReport(report.imported, report.duplicates, report.review, report.failed)}</p>
					{#if batchStopped}<p class="text-xs" style="color: #b45309">{t.shopping_batch_stopped}</p>{/if}
					<button type="button" class="w-full rounded-xl py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={closeBatch}>{t.shopping_batch_close}</button>
				{/if}
			</div>
		{/if}
	</section>
{/if}

{#if receipt && (phase === 'preview' || phase === 'saving')}
	<section class="scan-card space-y-3 rounded-2xl p-4" aria-labelledby="scan-preview-title">
		<div>
			<h2 id="scan-preview-title" class="font-semibold">{t.shopping_scan_preview_title}</h2>
			<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_scan_preview_hint}</p>
			{#if qrFound}<p class="mt-1 text-xs" style="color: var(--color-primary)">{t.shopping_scan_qr_found}</p>{/if}
			{#if engineState !== 'idle'}
				<div class="mt-1 text-xs" role="status" aria-live="polite" data-testid="scan-engine" data-state={engineState}>
					{#if engineState === 'reading'}<p style="color: var(--color-primary)">{t.shopping_scan_engine_reading}</p>
						<EngineProgress progress={engineProgress} expected={engineExpected} />
					{:else if engineState === 'applied'}<p style="color: var(--color-primary)">{t.shopping_scan_engine_applied}</p>
					{:else if engineState === 'fallback'}<p style="color: var(--color-on-surface-variant)" data-reason={engineReason}>{engineReason ? messages[`shopping_scan_engine_reason_${engineReason}`] : t.shopping_scan_engine_fallback}</p>
					{:else if engineState === 'worse'}
						<p style="color: #b45309" data-testid="scan-engine-worse">{engineQuality
							? shoppingScanEngineWorse(engineQuality.items, differenceText(engineQuality.difference, receipt.currency), engineQuality.ocrItems, differenceText(engineQuality.ocrDifference, receipt.currency))
							: t.shopping_scan_engine_fallback}</p>
						<button type="button" class="mt-1 rounded-lg px-2 py-1 font-semibold" style="color: var(--color-primary)" onclick={previewWorse}>{t.shopping_scan_engine_show_worse}</button>
					{:else if engineState === 'previewing'}
						<p style="color: #b45309">{t.shopping_scan_engine_previewing}</p>
						<button type="button" class="mt-1 rounded-lg px-2 py-1 font-semibold" style="color: var(--color-primary)" onclick={restoreBasic} data-testid="scan-engine-restore">{t.shopping_scan_engine_restore}</button>
					{:else if engineState === 'ready'}
						<p>{t.shopping_scan_engine_ready}</p>
						<button type="button" class="mt-1 rounded-lg px-2 py-1 font-semibold" style="color: var(--color-primary)" onclick={() => applyEngine()}>{t.shopping_scan_engine_apply}</button>
					{/if}
				</div>
			{/if}
		</div>
		{#if gate}
			<div class="scan-gate rounded-xl p-3 text-sm" role="status" data-testid="scan-gate">
				<p class="font-semibold">{t.shopping_scan_gate_title}</p>
				{#if gate.totalDifference !== null}<p>{shoppingScanGateTotal(money(Math.abs(gate.totalDifference), receipt.currency))}</p>{/if}
				{#if gate.printedCount !== null}<p>{shoppingScanGateCount(gate.printedCount, gate.read)}</p>{/if}
				<p class="mt-1 text-xs">{t.shopping_scan_gate_hint}</p>
			</div>
		{/if}
		<div class="grid grid-cols-[1fr_6rem] gap-2">
			<div><label class="mb-1 block text-xs font-medium" for="scan-store">{t.shopping_scan_store}</label><input id="scan-store" class="scan-input" bind:value={receipt.storeName} maxlength="100"/></div>
			<div><label class="mb-1 block text-xs font-medium" for="scan-currency">{t.shopping_currency_label}</label><select id="scan-currency" class="scan-input" bind:value={receipt.currency}><option value="PLN">PLN</option><option value="EUR">EUR</option></select></div>
		</div>
		{#if otherCurrency}<p class="text-xs" role="status" style="color: #b45309">{shoppingScanCurrencyOther(otherCurrency)}</p>{/if}
		<div class="grid grid-cols-2 gap-2">
			<div><label class="mb-1 block text-xs font-medium" for="scan-date">{t.shopping_hub_purchase_date}</label><input id="scan-date" class="scan-input" type="date" bind:value={receipt.date} oninput={() => { if (receipt) receipt.dateGuessed = false; }} required/></div>
			<div><label class="mb-1 block text-xs font-medium" for="scan-time">{t.shopping_hub_purchase_time}</label><input id="scan-time" class="scan-input" type="time" bind:value={receipt.time} oninput={() => { if (receipt) receipt.timeGuessed = false; }}/></div>
		</div>
		<div><label class="mb-1 block text-xs font-medium" for="scan-number">{t.shopping_scan_receipt_number}</label><input id="scan-number" class="scan-input" bind:value={receipt.receiptNumber} maxlength="64"/></div>
		{#each similar as match (match.id)}
			<p class="rounded-xl p-3 text-xs" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent)">
				{shoppingScanSimilar(displayDate(new Date(match.purchasedAt), { day: 'numeric', month: 'short', year: 'numeric' }, currentLang()), match.storeName ?? '—', match.total === null ? '—' : money(match.total, match.currency))}
				<span class="mt-1 block font-medium" data-testid="scan-similar-fields">{shoppingScanSimilarMatched(match.matched.map(field => matchLabel(field)).join(', '))}</span>
			</p>
		{/each}

		{#if !receipt.lines.length}<p class="text-sm">{t.shopping_scan_no_items}</p>{/if}
		<ol class="space-y-2">
			{#each receipt.lines as line, index (line.key)}
				{@const problems = showProblems ? lineProblems(line) : []}
				{@const paid = linePaid(line)}
				{@const status = lineStatus(line)}
				{@const gross = lineGross(line)}
				<li class="scan-line rounded-xl p-3" class:scan-line-ok={status === 'ok'} class:scan-line-low={status === 'check'} class:scan-line-missing={status === 'missing'} class:scan-line-unconfirmed={status === 'unconfirmed'} data-status={status}>
					{#if status === 'unconfirmed'}<p class="mb-2 text-xs font-semibold" style="color: var(--color-error)" data-testid="scan-unconfirmed" data-reason={line.unconfirmedReason ?? 'unseen'}>⚠ {line.unconfirmedReason === 'arithmetic' ? t.shopping_scan_row_unconfirmed_arithmetic : line.unconfirmedReason === 'low_confidence' ? t.shopping_scan_row_unconfirmed_low_confidence : t.shopping_scan_row_unconfirmed}</p>
					{:else if status === 'missing'}<p class="mb-2 text-xs font-semibold" style="color: var(--color-error)">✕ {t.shopping_scan_row_missing}</p>
					{:else if status === 'check'}<p class="mb-2 text-xs font-semibold" style="color: #b45309">⚠ {t.shopping_scan_low_confidence}</p>
					{:else if line.checked && !lineEdited(line)}<p class="mb-2 text-xs font-semibold" style="color: #15803d">✓ {t.shopping_scan_row_checked}</p>{/if}
					{#if status !== 'ok' && line.suggestion && line.suggestion.name !== line.name}
						<div class="mb-2 flex flex-wrap items-center gap-2 text-xs" data-testid="scan-suggestion">
							<span>{shoppingScanSuggest(line.suggestion.name)}</span>
							<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="background: var(--color-surface-container); color: var(--color-primary)" onclick={() => takeSuggestion(line)}>{t.shopping_scan_suggest_use}</button>
						</div>
					{/if}
					{#if status !== 'ok' && crops[line.key]}<img class="scan-crop mb-2" src={crops[line.key]} alt={t.shopping_scan_row_photo} data-testid="scan-row-photo"/>{/if}
					<label class="mb-1 block text-xs font-medium" for="scan-name-{line.key}">{t.shopping_scan_item_name}</label>
					<input id="scan-name-{line.key}" class="scan-input" class:scan-invalid={problems.includes('name')} bind:value={line.name} maxlength="160"/>
					{#if savedAsName(line)}<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)" data-testid="scan-saved-as">{shoppingScanSavedAs(savedAsName(line)!)}</p>{/if}
					<div class="mt-2 grid grid-cols-3 gap-2">
						<div><label class="mb-1 block text-xs font-medium" for="scan-qty-{line.key}">{t.shopping_scan_quantity}{line.unit ? ` (${line.unit})` : ''}</label><input id="scan-qty-{line.key}" class="scan-input" class:scan-invalid={problems.includes('quantity')} inputmode="decimal" bind:value={line.quantity}/></div>
						<div><label class="mb-1 block text-xs font-medium" for="scan-unit-price-{line.key}">{t.shopping_scan_unit_price}{line.unit ? ` / ${line.unit}` : ''}</label><input id="scan-unit-price-{line.key}" class="scan-input" class:scan-invalid={problems.includes('price')} inputmode="decimal" bind:value={line.unitPrice} data-testid="scan-unit-price"/></div>
						<div><label class="mb-1 block text-xs font-medium" for="scan-discount-{line.key}">{t.shopping_scan_discount}</label><input id="scan-discount-{line.key}" class="scan-input" class:scan-invalid={problems.includes('discount')} inputmode="decimal" bind:value={line.discount}/></div>
					</div>
					<label class="mt-2 mb-1 block text-xs font-medium" for="scan-product-{line.key}">{t.shopping_scan_product}</label>
					<select id="scan-product-{line.key}" class="scan-input" bind:value={line.productId} onchange={() => line.matchedVia = null}>
						<option value={NEW_PRODUCT}>{t.shopping_scan_new_product}</option>
						{#each sortedProducts as product (product.id)}<option value={product.id}>{product.label}</option>{/each}
					</select>
					{#if lineCategoryQuestion(line)}
						{@const question = lineCategoryQuestion(line)!}
						<div class="mt-2 rounded-lg p-2 text-xs" style="background: var(--color-surface-container)" data-testid="scan-category-question">
							<p>{shoppingCategoryConflict(products.find(product => product.id === line.productId)?.label ?? line.name, categoryLabel(question.current, currentLang()), categoryLabel(question.proposed, currentLang()))}</p>
							<div class="mt-1 flex flex-wrap gap-2">
								<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="background: {line.categoryChoice === 'keep' ? 'var(--color-primary)' : 'var(--color-surface)'}; color: {line.categoryChoice === 'keep' ? 'var(--color-on-primary)' : 'var(--color-primary)'}" aria-pressed={line.categoryChoice === 'keep'} onclick={() => line.categoryChoice = 'keep'}>{t.shopping_category_keep}</button>
								<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="background: {line.categoryChoice === 'receipt' ? 'var(--color-primary)' : 'var(--color-surface)'}; color: {line.categoryChoice === 'receipt' ? 'var(--color-on-primary)' : 'var(--color-primary)'}" aria-pressed={line.categoryChoice === 'receipt'} onclick={() => line.categoryChoice = 'receipt'}>{t.shopping_category_use_receipt}</button>
							</div>
						</div>
					{/if}
					<div class="mt-2 flex items-center justify-between gap-2 text-xs" style="color: var(--color-on-surface-variant)">
						<span data-testid="scan-line-paid">{gross !== null && line.quantity.trim() !== '1' ? `${shoppingScanLineMath(line.quantity.trim(), line.unitPrice.trim(), money(gross, receipt.currency))} · ` : ''}{paid === null ? '' : shoppingScanPaid(money(paid, receipt.currency))}{line.matchedVia ? ` · ${viaLabel(line.matchedVia)}` : ''}</span>
						<button type="button" class="rounded-lg px-2 py-1 font-semibold" style="color: var(--color-error)" aria-label="{t.shopping_scan_remove_line} {index + 1}" onclick={() => removeLine(line.key)}>{t.shopping_scan_remove_line}</button>
					</div>
				</li>
			{/each}
		</ol>
		<button type="button" class="w-full rounded-xl py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-primary); border: 1px solid var(--color-outline-variant)" onclick={() => receipt!.lines.push(emptyLine())}>+ {t.shopping_scan_add_line}</button>

		<div class="text-sm">
			<p class="font-semibold" data-testid="scan-items-total">{shoppingScanItemsTotal(money(itemsTotal, receipt.currency))}</p>
			<p class="text-xs" style="color: var(--color-on-surface-variant)" data-testid="scan-items-count">{shoppingScanItemsCount(itemsCount.lines, itemsCount.pieces)}</p>
			{#if receipt.deposit}
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingScanDeposit(money(receipt.deposit, receipt.currency))}</p>
			{/if}
			{#if receipt.total !== null}
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingScanPrintedTotal(money(receipt.total, receipt.currency))}</p>
				{#if totalDiffers(receipt)}<p class="text-xs" role="status" style="color: #b45309">{t.shopping_scan_total_differs}</p>{/if}
			{/if}
		</div>
		{#if error}<p class="text-sm" role="alert" style="color: var(--color-error)">{error}</p>{/if}
		{#if gate && confirmGate}
			<div class="scan-gate space-y-2 rounded-xl p-3 text-sm" role="alertdialog" aria-labelledby="scan-gate-confirm">
				<p id="scan-gate-confirm">{t.shopping_scan_save_anyway_confirm}</p>
				<div class="flex gap-2">
					<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => { confirmGate = false; }}>{t.shopping_scan_save_anyway_back}</button>
					<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: #b45309; color: #fff" disabled={phase === 'saving'} onclick={() => save(true)}>{phase === 'saving' ? '…' : t.shopping_scan_save_anyway_yes}</button>
				</div>
			</div>
		{:else}
			<div class="flex gap-2">
				<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={phase === 'saving'} onclick={discard}>{t.shopping_scan_cancel}</button>
				<button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: {gate ? '#b45309' : 'var(--color-primary)'}; color: {gate ? '#fff' : 'var(--color-on-primary)'}" disabled={phase === 'saving'} onclick={() => save()}>{phase === 'saving' ? '…' : gate ? t.shopping_scan_save_anyway : t.shopping_scan_save}</button>
			</div>
		{/if}
	</section>
{/if}

<style>
	.scan-card{background:var(--color-surface-container)}
	.scan-line{background:var(--color-surface);border:1px solid var(--color-outline-variant)}
	.scan-gate{background:color-mix(in srgb,#d97706 12%,var(--color-surface));border:1px solid #d97706}
	.scan-crop{display:block;width:100%;height:auto;border-radius:8px;border:1px solid var(--color-outline-variant)}
	.scan-line-ok{border-left:4px solid #16a34a}
	.scan-line-low{border-color:#d97706;border-left-width:4px;background:color-mix(in srgb,#d97706 7%,var(--color-surface))}
	.scan-line-unconfirmed{border-color:var(--color-error);border-left-width:4px;border-style:dashed;background:color-mix(in srgb,var(--color-error) 10%,var(--color-surface))}
	.scan-line-missing{border-color:var(--color-error);border-left-width:4px;background:color-mix(in srgb,var(--color-error) 6%,var(--color-surface))}
	.scan-input{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.scan-input:focus{outline:2px solid var(--color-primary);outline-offset:1px}
	.scan-invalid{border-color:var(--color-error);outline-color:var(--color-error)}
</style>
