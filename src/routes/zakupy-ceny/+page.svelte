<script lang="ts">
	import { onMount } from 'svelte';
	import { HUB_TABS, type HubTab } from '#lib/shoppingHubTabs';
	import { currentLang } from '#lib/i18n.svelte';
	import { normalizeProductText } from '#lib/productText';
	import { allProductNames, localizedProductName } from '#lib/productNames/display';
	import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
	import { MANUAL_CATEGORIES, getCategoryByKey, getCategoryKey } from '#lib/categories';
	import { categoryLabel } from '#lib/productCategory';
	import { CATALOG_ORDERS, readCatalogOrder, saveCatalogOrder, sortCatalog, type CatalogOrder } from '#lib/shoppingOrder';
	import { catalogUnitPrice, localizeQuantityText, unitLabel, type UnitLabels } from '#lib/shoppingUnits';
	import { estimateLineName } from '#lib/productNames/display';
	import { searchProducts } from '#lib/productSearch';
	import { shoppingMergeAllSure, shoppingMergeAllSureConfirm, shoppingMergeAllSureDone, shoppingMergeSelectProduct, shoppingMergeSelected, shoppingMergeSelectedConfirm, shoppingMergeSelectedDone, shoppingNamesFillResult } from '#lib/i18n.svelte';
	import { t, shoppingCategoryConflict, shoppingCatalogReviewFilled, shoppingCatalogReviewCategorized, shoppingBaseName, shoppingImportAvailable, shoppingImportDone, shoppingProductDeleteConfirm, shoppingReceiptSaved } from '#lib/i18n.svelte';
	import { shoppingErrorText } from '#lib/shoppingErrors';
	import { SHOPPING_CURRENCIES, defaultShoppingCurrency, formatMoney, formatQuantity, parseShoppingCurrency, unitPrice, type ShoppingCurrency } from '#lib/shoppingMoney';
	import { displayDate, displayTime } from '#lib/dateDisplay';
	import AppBottomNav from '#lib/components/AppBottomNav.svelte';
	import BarcodeScanner from '#lib/components/BarcodeScanner.svelte';
	import ReceiptScan from '#lib/components/ReceiptScan.svelte';
	import PortabilityImport from '#lib/components/PortabilityImport.svelte';
	import ListEstimatePanel from '#lib/components/ListEstimatePanel.svelte';
	import EstimateLineInfo from '#lib/components/EstimateLineInfo.svelte';
	import { fetchListEstimate, type ListEstimate } from '#lib/listEstimate';
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { SHARE_CACHE, takeShare } from '#lib/shareTarget';

	type Price = { id: string; productId: string; receiptId: string | null; price: number; quantity: number; unit: string | null; storeName: string | null; purchasedAt: number; createdAt: number; currency: string };
	type ProductName = { locale: ProductNameLocale; name: string; source: 'auto' | 'manual' };
	type Product = { id: string; name: string; nameLocale: ProductNameLocale | null; names: ProductName[]; brand: string | null; barcode: string | null; barcodes?: string[]; storeCodes?: Array<{ store: string; code: string }>; receiptNames?: string[]; unit: string | null; createdAt: number; latestPrice: Price | null; priceHistory: Price[]; category?: string | null; categorySource?: 'auto' | 'receipt' | 'manual' | null };
	type ReceiptItem = Price & { productName: string | null };
	type Receipt = { id: string; storeName: string | null; purchasedAt: number; total: number | null; currency: string; receiptNumber?: string | null; source: string; itemCount: number; items: ReceiptItem[] };
	type HubData = { products: Product[]; receipts: Receipt[]; stats: { productCount: number; priceCount: number; receiptCount: number } };

	let data = $state<HubData>({ products: [], receipts: [], stats: { productCount: 0, priceCount: 0, receiptCount: 0 } });
	type SharedProduct = { name: string; nameLocale?: string | null; names?: { locale: string; name: string }[]; brand: string | null; unit: string | null; sourceUsername: string | null; barcodes: string[] };
	// Exactly the fields /api/shopping-hub/shared returns for other users' prices.
	type SharedPrice = { price: number; quantity: number; unit: string | null; storeName: string | null; currency: string; purchasedAt: number; productName: string | null; sourceUsername: string | null };
	type SharedReceipt = { storeName: string | null; purchasedAt: number; total: number | null; currency: string; itemCount: number; sourceUsername: string | null; items: SharedPrice[] };
	let sharedData = $state<{ products: SharedProduct[]; prices: SharedPrice[]; receipts: SharedReceipt[]; history: SharedPrice[] }>({ products: [], prices: [], receipts: [], history: [] });
	let loading = $state(true);
	let saving = $state(false);
	let error = $state('');
	let notice = $state('');
	let section = $state<HubTab | 'receipt'>('overview');
	let addProductOpen = $state(false);
	let barcodeScannerOpen = $state(false);
	let selectedProductId = $state<string | null>(null);
	let mergeOpen = $state(false);
	let mergeSearch = $state('');
	let showAllMergeTargets = $state(false);
	let mergeTargetId = $state<string | null>(null);
	let newProductBarcode = $state('');
	let editingProduct = $state(false);
	let productEditName = $state('');
	let productEditLocale = $state<ProductNameLocale>('pl');
	let productEditBrand = $state('');
	let productEditUnit = $state('');
	let productEditPrice = $state('');
	let productEditStore = $state('');
	let productEditDate = $state('');
	let selectedReceiptId = $state<string | null>(null);
	// "Receipt saved, N lines" belongs to the receipt just saved: it goes away as soon
	// as another receipt (or the list) is shown, instead of staying on top of it.
	let noticeReceipt = $state<{ id: string; text: string } | null>(null);
	$effect(() => {
		if (noticeReceipt && selectedReceiptId !== noticeReceipt.id) {
			if (notice === noticeReceipt.text) notice = '';
			noticeReceipt = null;
		}
	});
	let editingReceiptId = $state<string | null>(null);
	let receiptEditStoreName = $state('');
	let receiptEditDate = $state('');
	let receiptEditTime = $state('');
	let receiptEditLines = $state('');
	let receiptEditNumber = $state('');
	let receiptSearch = $state('');
	let receiptRange = $state('all');
	let productRange = $state('30');
	let catalogOrder = $state<CatalogOrder>('category');
	onMount(() => { catalogOrder = readCatalogOrder(page.data.user?.id); });
	const CATALOG_ORDER_LABELS: Record<CatalogOrder, () => string> = { category: () => t.shopping_order_category, alpha: () => t.shopping_order_alpha };
	function chooseCatalogOrder(order: CatalogOrder) {
		catalogOrder = order;
		saveCatalogOrder(order, page.data.user?.id);
	}
	let chartRange = $state('all');
	let productName = $state('');
	let productBrand = $state('');
	let productBarcode = $state('');
	let productUnit = $state('');
	let storeName = $state('');
	// Last currency used on a receipt or price, otherwise PLN for Polish and EUR for other languages.
	const preferredCurrency = $derived<ShoppingCurrency>(
		parseShoppingCurrency(data.receipts[0]?.currency) ??
		parseShoppingCurrency([...data.products].flatMap(product => product.latestPrice ? [product.latestPrice] : []).sort((a, b) => b.createdAt - a.createdAt)[0]?.currency) ??
		defaultShoppingCurrency(currentLang()));
	let receiptCurrencyChoice = $state<ShoppingCurrency | null>(null);
	let receiptEditCurrency = $state<ShoppingCurrency>('EUR');
	let productEditCurrencyChoice = $state<ShoppingCurrency | null>(null);
	const receiptCurrency = $derived(receiptCurrencyChoice ?? preferredCurrency);
	const productEditCurrency = $derived(productEditCurrencyChoice ?? preferredCurrency);
	const now = new Date();
	const localDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	const localTime = (date: Date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
	let receiptDate = $state(localDate(now));
	let receiptTime = $state(localTime(now));
	let receiptLines = $state('');
	// Localized API error (stable codes from /api/shopping-hub) shown to the user.
	class ApiMessage extends Error {}
	const apiFailure = (body: unknown) => new ApiMessage(shoppingErrorText(body, t as Record<string, string>));
	const failureText = (failure: unknown) => failure instanceof ApiMessage ? failure.message : t.shopping_error_generic;
	let confirmDeleteReceiptId = $state<string | null>(null);
	let confirmDeleteProductId = $state<string | null>(null);
	let importAvailable = $state(0);
	// The scanned receipt preview replaces the manual form while it is open.
	let scanPreviewOpen = $state(false);
	const scanProducts = $derived(data.products.map(product => ({ id: product.id, label: shown(product), category: product.category ?? null })));
	type CategoryConflict = { line: number; productId: string; productName: string; current: string; proposed: string };
	// Saved receipt lines whose product has another category than the receipt's department.
	let categoryConflicts = $state<CategoryConflict[]>([]);
	async function answerCategoryConflict(conflict: CategoryConflict, useReceipt: boolean) {
		if (useReceipt) {
			saving = true; error = '';
			try {
				const response = await fetch('/api/shopping-hub/category', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: conflict.productId, category: conflict.proposed }) });
				const result = await response.json();
				if (!response.ok) throw apiFailure(result);
				notice = t.shopping_category_changed;
				await loadData();
			} catch (e) { error = failureText(e); return; }
			finally { saving = false; }
		}
		categoryConflicts = categoryConflicts.filter(entry => entry.productId !== conflict.productId);
	}

	async function receiptScanned(saved: { receiptId: string; itemCount: number; duplicate: boolean; categoryConflicts?: CategoryConflict[] }) {
		categoryConflicts = saved.categoryConflicts ?? [];
		error = '';
		notice = saved.duplicate ? t.shopping_scan_already_saved : shoppingReceiptSaved(saved.itemCount);
		section = 'overview';
		selectedReceiptId = saved.receiptId;
		noticeReceipt = { id: saved.receiptId, text: notice };
		await loadData();
	}

	async function importSharedProducts() {
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = shoppingImportDone(result.synced, result.matched);
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}
	const money = (value: number, currency: string) => formatMoney(value, currency, currentLang());
	const qty = (value: number) => formatQuantity(value, currentLang());
	// Price of one unit; falls back to the line price when the quantity is unknown.
	const perUnit = (price: { price: number; quantity: number }) => unitPrice(price.price, price.quantity) ?? price.price;
	// Units in the interface language; a price per g or ml shown per kg or l, "—" when it rounds to nothing.
	// The estimate line's category: its product's, else what the list rules make of the entry ('default' shows none).
	const estimateCategory = (line: { name: string; match: { category?: string } | null }) => {
		const key = line.match?.category ?? getCategoryKey(line.name, null, currentLang());
		return key === 'default' ? '' : key;
	};
	const unitLabels = (): UnitLabels => ({ piece: t.shopping_unit_piece, pack: t.shopping_unit_pack });
	const unitText = (unit: string | null | undefined) => unitLabel(unit, unitLabels());
	const catalogPrice = (price: { price: number; quantity: number; unit: string | null }, fallbackUnit: string | null = null) => catalogUnitPrice(price, fallbackUnit);
	const unitPriceText = (price: { price: number; quantity: number; unit: string | null; currency: string }, fallbackUnit: string | null | undefined = null) => {
		const shown = catalogPrice(price, fallbackUnit ?? null);
		return shown ? `${money(shown.amount, price.currency)}${shown.unit ? ` / ${unitText(shown.unit)}` : ''}` : '—';
	};
	const dateText = (value: number) => displayDate(new Date(value), { day: 'numeric', month: 'short', year: 'numeric' }, currentLang());
	const dateTimeText = (value: number) => `${dateText(value)} · ${displayTime(value, currentLang())}`;
	const dateInput = (value: number) => localDate(new Date(value));
	const selectedProduct = $derived(data.products.find(product => product.id === selectedProductId) ?? null);
	// Product name in the app language; the base name when there is no translation.
	const shown = (product: { name: string; nameLocale?: string | null; names?: { locale: string; name: string }[] }) => localizedProductName(product, currentLang());
	const localeName = (locale: string) => ({ pl: t.shopping_locale_name_pl, fr: t.shopping_locale_name_fr, en: t.shopping_locale_name_en, de: t.shopping_locale_name_de } as Record<string, string>)[locale] ?? locale;
	// All four languages, the base one too: each can be corrected from any interface language.
	const nameLocales = PRODUCT_NAME_LOCALES;
	const mergeCandidates = $derived.by(() => {
		if (!selectedProduct) return [];
		const source = allProductNames(selectedProduct).join(' ').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
		const text = (product: Product) => allProductNames(product).join(' ').toLocaleLowerCase();
		return data.products.filter(product => product.id !== selectedProduct.id)
			.map(product => ({ product, score: source.filter(token => text(product).includes(token)).length / Math.max(source.length, 1) }))
			.sort((a, b) => b.score - a.score || shown(a.product).localeCompare(shown(b.product)))
			.filter(item => !mergeSearch || text(item.product).includes(mergeSearch.toLocaleLowerCase()) || (item.product.brand ?? '').toLocaleLowerCase().includes(mergeSearch.toLocaleLowerCase()));
	});
	const mergeTarget = $derived(data.products.find(product => product.id === mergeTargetId) ?? null);
	const selectedReceipt = $derived(data.receipts.find(receipt => receipt.id === selectedReceiptId) ?? null);
	const filteredReceipts = $derived(data.receipts.filter(receipt => {
		const matches = (receipt.storeName ?? '').toLocaleLowerCase().includes(receiptSearch.toLocaleLowerCase());
		const days = receiptRange === 'all' ? 0 : Number(receiptRange);
		return matches && (!days || receipt.purchasedAt >= Date.now() - days * 86400000);
	}));
	const recentProducts = $derived(sortCatalog(data.products.filter(product => {
		const days = productRange === 'all' ? 0 : Number(productRange);
		if (!days) return true;
		const cutoff = Date.now() - days * 86400000;
		// Filter by actual purchase observations, not when the catalog entry was created.
		return product.priceHistory.length
			? product.priceHistory.some(price => price.purchasedAt >= cutoff)
			: product.createdAt >= cutoff;
	}), catalogOrder, currentLang(), { name: shown, category: product => product.category }));
	// Live search over the period filter and the chosen order.
	let productSearch = $state('');
	const visibleProducts = $derived(searchProducts(recentProducts, productSearch, shown));
	// The chart shows one currency: that of the product's latest price.
	const chartCurrency = $derived(selectedProduct?.latestPrice?.currency ?? null);
	const chartHistory = $derived((selectedProduct?.priceHistory ?? []).filter(price => (chartRange === 'all' || price.purchasedAt >= Date.now() - Number(chartRange) * 86400000) && price.currency === chartCurrency).slice().sort((a, b) => a.purchasedAt - b.purchasedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id)));

	// Compare only observations recorded in the same unit and currency.
	const storeComparisons = $derived.by(() => {
		const history = selectedProduct?.priceHistory ?? [];
		const unitKey = (value: string | null) => (value ?? selectedProduct?.unit ?? '').trim().toLocaleLowerCase();
		const groups = new Map<string, Price[]>();
		for (const price of history) {
			const store = (price.storeName ?? '').trim();
			const unit = unitKey(price.unit);
			if (!store || !unit || price.quantity <= 0) continue;
			const key = store.toLocaleLowerCase() + '|' + unit + '|' + price.currency;
			groups.set(key, [...(groups.get(key) ?? []), price]);
		}
		return [...groups.entries()].map(([key, prices]) => {
			const sorted = prices.slice().sort((a,b) => b.purchasedAt-a.purchasedAt || b.createdAt-a.createdAt);
			const latest = sorted[0];
			const shown = catalogPrice(latest, selectedProduct?.unit ?? null);
			return shown ? { key, store: latest.storeName!, unit: unitText(shown.unit ?? unitKey(latest.unit)), currency: latest.currency, latestPrice: shown.amount, date: latest.purchasedAt, observations: prices.length } : null;
		}).filter(comparison => comparison !== null).sort((a,b) => a.latestPrice-b.latestPrice);
	});
	const bestStorePrice = $derived(storeComparisons.length ? storeComparisons[0] : null);
	const chartPoints = $derived.by(() => {
		if (!chartHistory.length) return '';
		const values = chartHistory.map(price => catalogPrice(price, selectedProduct?.unit ?? null)?.amount ?? 0);
		const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
		return values.map((value, index) => {
			const x = chartHistory.length === 1 ? 50 : 12 + index * 276 / (chartHistory.length - 1);
			const y = 92 - ((value - min) / span) * 72;
			return x + ',' + y;
		}).join(' ');
	});
	const priceChange = (product: Product) => {
		const history = product.priceHistory;
		if (history.length < 2 || history[0].currency !== history[1].currency) return null;
		const latest = catalogPrice(history[0], product.unit), previous = catalogPrice(history[1], product.unit);
		// No arrow for an unchanged price ("↓ 0,00 €").
		return latest && previous && latest.unit === previous.unit && Math.abs(latest.amount - previous.amount) >= 0.005 ? latest.amount - previous.amount : null;
	};
	const rangeLabel = (range: string) => range === 'all' ? (t.shopping_hub_all_history) : range === '7' ? (t.shopping_hub_7_days) : range === '30' ? (t.shopping_hub_30_days) : range === '90' ? (t.shopping_hub_3_months) : range === '180' ? (t.shopping_hub_6_months) : (t.shopping_hub_1_year);

	async function loadData() {
		loading = true;
		try {
			// Shared catalogs are only previewed here; importing them is an explicit action.
			const [response, sharedResponse, previewResponse] = await Promise.all([
				fetch('/api/shopping-hub'),
				fetch('/api/shopping-hub/shared'),
				fetch('/api/shopping-hub/sync')
			]);
			if (!response.ok) throw new Error();
			data = await response.json();
			if (sharedResponse.ok) sharedData = await sharedResponse.json();
			importAvailable = previewResponse.ok ? Number((await previewResponse.json()).synced) || 0 : 0;
		} catch { error = t.shopping_hub_could_not_load_data; }
		finally { loading = false; }
	}
	onMount(loadData);

	// "Share to Groly": the service worker kept a shared receipt on this device and
	// opened /zakupy-ceny?share=<id>. It is read once for this account and deleted.
	let sharedReceipt = $state<{ files: File[]; text: string | null } | null>(null);
	onMount(() => {
		const id = page.url.searchParams.get('share');
		if (!id) return;
		const clean = new URL(page.url.href);
		clean.searchParams.delete('share');
		replaceState(clean, page.state);
		section = 'receipt';
		void (async () => {
			if (id === 'unavailable' || id === 'failed' || id === 'empty' || !('caches' in window)) {
				notice = id === 'empty' ? t.shopping_share_empty : t.shopping_share_unavailable;
				return;
			}
			const userId = (page.data as { user?: { id?: string } | null }).user?.id ?? null;
			const share = await takeShare(await caches.open(SHARE_CACHE), id, userId).catch(() => null);
			if (!share) { notice = t.shopping_share_unavailable; return; }
			if (share.manifest.rejected.length) error = t.shopping_share_rejected;
			if (share.files.length || share.manifest.text) sharedReceipt = { files: share.files, text: share.manifest.text };
			else if (!share.manifest.rejected.length) notice = t.shopping_share_empty;
		})();
	});

	// Estimate of one of the user's shopping lists, worked out by the server.
	type ShoppingListOption = { id: string; name: string; openCount: number };
	let estimateLists = $state<ShoppingListOption[] | null>(null);
	let estimateListId = $state('');
	let hubEstimate = $state<ListEstimate | null>(null);
	let hubEstimateLoading = $state(false);
	async function loadEstimateLists() {
		try {
			const response = await fetch('/api/lists?kind=shopping', { cache: 'no-store' });
			if (!response.ok) { estimateLists = []; return; }
			const result = await response.json() as { lists?: Array<{ id: string; name: string; kind?: string; openCount?: number }> };
			estimateLists = (result.lists ?? []).filter(list => (list.kind ?? 'shopping') === 'shopping')
				.map(list => ({ id: list.id, name: list.name, openCount: Number(list.openCount) || 0 }));
			estimateListId ||= (estimateLists.find(list => list.openCount > 0) ?? estimateLists[0])?.id ?? '';
		} catch { estimateLists = []; }
	}
	onMount(() => { void loadEstimateLists(); });
	$effect(() => {
		const target = estimateListId;
		if (!target) { hubEstimate = null; return; }
		const controller = new AbortController();
		hubEstimateLoading = true;
		void fetchListEstimate(target, { signal: controller.signal }).then(next => {
			if (controller.signal.aborted) return;
			hubEstimate = next;
			hubEstimateLoading = false;
		});
		return () => controller.abort();
	});

	async function addProduct(event: SubmitEvent) {
		event.preventDefault();
		if (!productName.trim()) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: productName, brand: productBrand, barcode: productBarcode, unit: productUnit }) });
			const result = await response.json();
			const scannedPrice = productEditPrice.trim();
			if (response.status === 409 && typeof result.productId === 'string' && (result.error === 'duplicate_product_name' || result.error === 'barcode_name_conflict')) {
				// The product already exists: never create a duplicate or attach the EAN silently.
				const existing = data.products.find(product => product.id === result.productId);
				if (result.error === 'duplicate_product_name' && scannedPrice && existing) {
					const priceResponse = await fetch('/api/shopping-hub', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: existing.id, name: existing.name, brand: existing.brand, unit: existing.unit, price: scannedPrice, currency: productEditCurrency, storeName: productEditStore, purchasedAt: productEditDate ? new Date(`${productEditDate}T12:00:00`).getTime() : undefined }) });
					const priceResult = await priceResponse.json();
					if (!priceResponse.ok) throw apiFailure(priceResult);
					notice = t.shopping_existing_product_price_added;
				} else if (result.error === 'duplicate_product_name') {
					notice = t.shopping_existing_product_opened;
				} else {
					error = shoppingErrorText(result, t as Record<string, string>);
				}
				productName = ''; productBrand = ''; productBarcode = ''; productUnit = '';
				productEditPrice = ''; productEditStore = ''; productEditDate = '';
				addProductOpen = false;
				section = 'products';
				selectedProductId = result.productId;
				await loadData();
				return;
			}
			if (!response.ok) throw apiFailure(result);
			if (scannedPrice) {
				const priceResponse = await fetch('/api/shopping-hub', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: result.id, name: result.name ?? productName, brand: result.brand ?? productBrand, unit: result.unit ?? productUnit, price: scannedPrice, currency: productEditCurrency, storeName: productEditStore, purchasedAt: productEditDate ? new Date(`${productEditDate}T12:00:00`).getTime() : undefined }) });
				const priceResult = await priceResponse.json();
				if (!priceResponse.ok) throw apiFailure(priceResult);
			}
			productName = ''; productBrand = ''; productBarcode = ''; productUnit = '';
			productEditPrice = ''; productEditStore = ''; productEditDate = '';
			addProductOpen = false;
			notice = scannedPrice
				? (t.shopping_hub_product_saved_and_a_new_price)
				: result.matched ? (t.shopping_hub_existing_product_matched_no_duplicate_was) : (t.shopping_hub_product_added_to_the_catalog);
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function deleteProduct() {
		if (!selectedProduct) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: selectedProduct.id }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			selectedProductId = null;
			confirmDeleteProductId = null;
			notice = t.shopping_hub_product_deleted_receipt_line_items_were;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}


	function beginProductEdit() {
		if (!selectedProduct) return;
		productEditName = selectedProduct.name;
		const appLocale = currentLang();
		productEditLocale = selectedProduct.nameLocale ?? ((PRODUCT_NAME_LOCALES as readonly string[]).includes(appLocale) ? appLocale as ProductNameLocale : 'en');
		productEditBrand = selectedProduct.brand ?? '';
		productEditUnit = selectedProduct.unit ?? '';
		productEditPrice = '';
		productEditStore = '';
		productEditDate = '';
		editingProduct = true;
		error = ''; notice = '';
	}

	async function saveProductEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!selectedProduct || !productEditName.trim()) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub', {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: selectedProduct.id, name: productEditName, nameLocale: productEditLocale, brand: productEditBrand, unit: productEditUnit, price: productEditPrice, currency: productEditCurrency, storeName: productEditStore, purchasedAt: productEditDate ? new Date(`${productEditDate}T12:00:00`).getTime() : undefined })
			});
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			editingProduct = false;
			notice = result.priceAdded ? (t.shopping_hub_product_details_saved_and_a_new) : (t.shopping_hub_product_details_saved_price_history_was);
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}


	/** The one "Zapisz" of the four languages: only the changed fields are sent; an empty one gives the language back to the automatic name. */
	async function saveProductNames(form: HTMLFormElement) {
		if (!selectedProduct) return;
		const values = new FormData(form);
		const names: Partial<Record<ProductNameLocale, string | null>> = {};
		for (const locale of nameLocales) {
			const before = locale === selectedProduct.nameLocale ? selectedProduct.name : selectedProduct.names.find(item => item.locale === locale)?.name ?? '';
			const value = String(values.get(`name-${locale}`) ?? '').trim();
			if (value !== before.trim()) names[locale] = value || null;
		}
		if (!Object.keys(names).length) { notice = t.shopping_names_unchanged; return; }
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/names', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, names }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = t.shopping_names_saved_all;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function saveProductCategory(value: string) {
		if (!selectedProduct) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/category', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, category: value || null }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = t.shopping_product_category_saved;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function resetProductName(locale: ProductNameLocale) {
		if (!selectedProduct) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/names', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, locale }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = t.shopping_names_reset_done;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function handleShoppingBarcode(code: string) {
		barcodeScannerOpen = false;
		error = ''; notice = '';
		try {
			const lookup = await fetch(`/api/barcode/${encodeURIComponent(code)}`);
			const found = await lookup.json();
			if (!lookup.ok) throw apiFailure(found);
			if (found.alreadyInCatalog && found.productId) {
				selectedProductId = found.productId;
				addProductOpen = false;
				await loadData();
				beginProductEdit();
				notice = t.shopping_hub_product_recognized_add_the_current_price;
				return;
			}
			if (selectedProduct) {
				const response = await fetch('/api/shopping-hub/barcodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, barcode: code }) });
				const result = await response.json();
				if (!response.ok) throw apiFailure(result);
				notice = t.shopping_hub_ean_code_assigned_to_the_product;
				await loadData();
				return;
			}
			productBarcode = code;
			if (found.name) productName = found.name;
			addProductOpen = true;
			notice = found.name
				? (t.shopping_hub_code_scanned_check_the_name_and)
				: (t.shopping_hub_code_scanned_enter_the_product_name);
		} catch (e) { error = failureText(e); }
	}

	async function addProductBarcode() {
		if (!selectedProduct || !newProductBarcode.trim()) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/barcodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, barcode: newProductBarcode.trim() }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			newProductBarcode = '';
			notice = t.shopping_hub_barcode_assigned_to_the_product;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function mergeProduct() {
		if (!selectedProduct || !mergeTarget) return;
		const targetId = mergeTarget.id;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId: selectedProduct.id, targetId }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			selectedProductId = targetId; mergeOpen = false; mergeSearch = ''; showAllMergeTargets = false; mergeTargetId = null;
			notice = t.shopping_hub_products_merged_price_history_and_barcodes;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}



	// The local catalog check: suggested merges, the button that runs it now, and "different products".
	type MergeReason = 'same_name' | 'dictionary' | 'same_stem' | 'receipt_alias' | 'store_code' | 'similar_words' | 'other_size';
	type MergeSuggestion = { a: { id: string; name: string }; b: { id: string; name: string }; reason: MergeReason; confidence: 'high' | 'medium' };
	let mergeSuggestions = $state<MergeSuggestion[]>([]);
	let sureCount = $state(0);
	let confirmMergeSure = $state(false);
	let reviewing = $state(false);
	const REVIEW_REASONS: Record<MergeReason, () => string> = {
		same_name: () => t.shopping_catalog_review_reason_same_name,
		dictionary: () => t.shopping_catalog_review_reason_dictionary,
		same_stem: () => t.shopping_catalog_review_reason_same_stem,
		receipt_alias: () => t.shopping_catalog_review_reason_receipt_alias,
		store_code: () => t.shopping_catalog_review_reason_store_code,
		similar_words: () => t.shopping_catalog_review_reason_similar_words,
		other_size: () => t.shopping_catalog_review_reason_other_size
	};
	function applySuggestions(result: { suggestions?: MergeSuggestion[]; sure?: number }) {
		mergeSuggestions = result.suggestions ?? [];
		sureCount = Number(result.sure) || 0;
	}
	async function loadMergeSuggestions() {
		try {
			const response = await fetch('/api/shopping-hub/catalog-review');
			if (response.ok) applySuggestions(await response.json());
		} catch { /* the catalog works without suggestions */ }
	}
	onMount(() => { void loadMergeSuggestions(); });
	async function reviewCatalog(body: Record<string, unknown>) {
		reviewing = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/catalog-review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			applySuggestions(result);
			if (body.action === 'merge_high') { confirmMergeSure = false; notice = shoppingMergeAllSureDone(Number(result.merged) || 0, Number(result.skipped) || 0); await loadData(); }
			if (body.action === 'run') { notice = `${shoppingCatalogReviewFilled(Number(result.filled) || 0)} ${shoppingCatalogReviewCategorized(Number(result.categorized) || 0)}`; await loadData(); }
		} catch (e) { error = failureText(e); }
		finally { reviewing = false; }
	}
	/** Merges the pair into the product with the longer price history (the first one on a tie). */
	async function mergeSuggested(pair: MergeSuggestion) {
		const history = (id: string) => data.products.find(product => product.id === id)?.priceHistory.length ?? 0;
		const [targetId, sourceId] = history(pair.b.id) > history(pair.a.id) ? [pair.b.id, pair.a.id] : [pair.a.id, pair.b.id];
		reviewing = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId, targetId }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = t.shopping_hub_products_merged_price_history_and_barcodes;
			await loadData();
			await loadMergeSuggestions();
		} catch (e) { error = failureText(e); }
		finally { reviewing = false; }
	}

	// "Zaznacz do scalenia": products picked in the list, merged into one chosen target.
	let selectMode = $state(false);
	let selectedForMerge = $state<string[]>([]);
	let mergeSelectedOpen = $state(false);
	let mergeSelectedTarget = $state<string | null>(null);
	const selectedProducts = $derived(selectedForMerge.map(id => data.products.find(product => product.id === id)).filter((product): product is Product => !!product));
	/** The product with the longest price history is the default target. */
	const defaultMergeTarget = $derived(selectedProducts.reduce<Product | null>((best, product) => !best || product.priceHistory.length > best.priceHistory.length ? product : best, null));
	const chosenMergeTarget = $derived(selectedProducts.find(product => product.id === mergeSelectedTarget) ?? defaultMergeTarget);
	function toggleSelectMode() {
		selectMode = !selectMode;
		selectedForMerge = [];
		mergeSelectedOpen = false;
		mergeSelectedTarget = null;
	}
	function toggleForMerge(id: string) {
		selectedForMerge = selectedForMerge.includes(id) ? selectedForMerge.filter(item => item !== id) : [...selectedForMerge, id];
		mergeSelectedOpen = false;
	}
	async function mergeSelected() {
		const target = chosenMergeTarget;
		if (!target || selectedProducts.length < 2) return;
		const sourceIds = selectedProducts.filter(product => product.id !== target.id).map(product => product.id);
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceIds, targetId: target.id }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			notice = shoppingMergeSelectedDone(sourceIds.length + 1);
			selectMode = false; selectedForMerge = []; mergeSelectedOpen = false; mergeSelectedTarget = null;
			await loadData();
			await loadMergeSuggestions();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	// "Uzupełnij brakujące tłumaczenia": one product (details) or the whole catalog.
	let filling = $state(false);
	async function fillTranslations(productId?: string) {
		filling = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/names', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'fill', locale: currentLang(), ...(productId ? { productId } : {}) }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			const count = (Number(result.filled) || 0) + (Number(result.aiFilled) || 0);
			notice = shoppingNamesFillResult(count, productId ? (result.missing ?? []).length : Number(result.remaining) || 0);
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { filling = false; }
	}

	type ParsedReceiptItem = { name: string; price: number; quantity: number; unit: string | null };
	type ParsedReceiptRow = { line: number; raw: string; item: ParsedReceiptItem | null; error: string | null };
	function parseReceiptLines(value: string): ParsedReceiptRow[] {
		return value.split('\n').map((raw, index) => ({ raw: raw.trim(), line: index + 1 })).filter(row => row.raw).map(row => {
			let name = '', rawPrice = '', rawQuantity = '', unit: string | null = null;
			if (/[;|\t]/.test(row.raw)) {
				const parts = row.raw.split(/[;|\t]/).map(part => part.trim());
				name = parts[0] ?? '';
				rawPrice = parts[1] ?? '';
				rawQuantity = parts[2] ?? '';
				unit = parts[3] || null;
			} else {
				const priceMatch = row.raw.match(/(?:^|\s)(\d+(?:[.,]\d{1,2})?)\s*€?$/);
				if (!priceMatch) return { ...row, item: null, error: t.shopping_hub_missing_price_at_the_end_of };
				rawPrice = priceMatch[1];
				name = row.raw.slice(0, priceMatch.index).trim();
				const quantityMatch = name.match(/^(.*?)\s+(\d+(?:[.,]\d+)?)\s*(kg|g|gram(?:ów|y)?|l|lit(?:r|ra|ry|rów)?|ml|cl|szt(?:\.)?|pcs?|opak(?:owanie|owania|owań)?|pack)$/i);
				if (quantityMatch) {
					name = quantityMatch[1].trim();
					rawQuantity = quantityMatch[2];
					unit = quantityMatch[3].toLocaleLowerCase();
				}
			}
			const price = Number(rawPrice.replace(',', '.'));
			const quantity = rawQuantity ? Number(rawQuantity.replace(',', '.')) : 1;
			if (!name) return { ...row, item: null, error: t.shopping_hub_missing_product_name };
			if (!Number.isFinite(price) || price < 0) return { ...row, item: null, error: t.shopping_hub_invalid_price };
			if (!Number.isFinite(quantity) || quantity <= 0) return { ...row, item: null, error: t.shopping_hub_invalid_quantity };
			return { ...row, item: { name, price, quantity, unit: unit || null }, error: null };
		});
	}
	const parsedReceiptLines = $derived(parseReceiptLines(receiptLines));
	const parsedReceiptEditLines = $derived(parseReceiptLines(receiptEditLines));
	const receiptItems = $derived(parsedReceiptLines.flatMap(row => row.item ? [row.item] : []));
	const receiptEditItems = $derived(parsedReceiptEditLines.flatMap(row => row.item ? [row.item] : []));

	function unusualPrice(item: ParsedReceiptItem, currency: ShoppingCurrency) {
		const key = normalizeProductText(item.name);
		// Any language name of the product counts ("Lait" on a receipt is the product "Mleko").
		const product = key ? data.products.find(candidate => allProductNames(candidate).some(name => normalizeProductText(name) === key)) : undefined;
		const history = product?.priceHistory.filter(price => price.currency === currency) ?? [];
		if (!history.length) return null;
		const latest = [...history].sort((a, b) => b.purchasedAt - a.purchasedAt || b.createdAt - a.createdAt)[0];
		const previousUnitPrice = perUnit(latest);
		const currentUnitPrice = perUnit(item);
		if (previousUnitPrice <= 0) return null;
		const change = (currentUnitPrice - previousUnitPrice) / previousUnitPrice;
		return Math.abs(change) >= 0.45 ? { change, previousUnitPrice, currentUnitPrice, currency } : null;
	}
	const receiptPriceWarnings = $derived(parsedReceiptLines.flatMap(row => row.item ? [{ name: row.item.name, warning: unusualPrice(row.item, receiptCurrency) }] : []).filter(entry => entry.warning));
	const receiptEditPriceWarnings = $derived(parsedReceiptEditLines.flatMap(row => row.item ? [{ name: row.item.name, warning: unusualPrice(row.item, receiptEditCurrency) }] : []).filter(entry => entry.warning));


	async function addReceipt(event: SubmitEvent) {
		event.preventDefault();
		const rows = parsedReceiptLines;
		const items = rows.flatMap(row => row.item ? [row.item] : []);
		if (!items.length || rows.some(row => !row.item)) {
			error = t.shopping_hub_fix_the_highlighted_lines_enter_a;
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeName, purchasedAt: new Date(`${receiptDate}T${receiptTime}`).getTime(), currency: receiptCurrency, items }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			receiptLines = ''; storeName = '';
			notice = shoppingReceiptSaved(result.itemCount);
			section = 'overview'; selectedReceiptId = result.receiptId; noticeReceipt = { id: result.receiptId, text: notice };
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function deleteReceipt(receiptId: string) {
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch(`/api/shopping-hub/receipts/${encodeURIComponent(receiptId)}`, { method: 'DELETE' });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			confirmDeleteReceiptId = null;
			editingReceiptId = null;
			selectedReceiptId = null;
			notice = t.shopping_receipt_deleted;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function beginReceiptEdit(receipt: Receipt) {
		editingReceiptId = receipt.id;
		receiptEditStoreName = receipt.storeName ?? '';
		receiptEditCurrency = parseShoppingCurrency(receipt.currency) ?? preferredCurrency;
		const purchased = new Date(receipt.purchasedAt);
		receiptEditDate = localDate(purchased);
		receiptEditTime = localTime(purchased);
		receiptEditNumber = receipt.receiptNumber ?? '';
		receiptEditLines = receipt.items.map(item => `${item.productName ?? t.shopping_unknown_product}; ${String(item.price).replace('.', ',')}; ${String(item.quantity).replace('.', ',')}; ${item.unit ?? ''}`).join('\n');
		error = ''; notice = '';
	}

	async function saveReceiptEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!editingReceiptId) return;
		const rows = parsedReceiptEditLines;
		const items = rows.flatMap(row => row.item ? [row.item] : []);
		if (!items.length || rows.some(row => !row.item)) {
			error = t.shopping_hub_fix_the_highlighted_lines_enter_a;
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch(`/api/shopping-hub/receipts/${editingReceiptId}`, {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ storeName: receiptEditStoreName, purchasedAt: new Date(`${receiptEditDate}T${receiptEditTime}`).getTime(), currency: receiptEditCurrency, receiptNumber: receiptEditNumber.trim() || null, items })
			});
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			editingReceiptId = null;
			notice = t.shopping_hub_receipt_updated;
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

</script>

<svelte:head>
	<title>{t.shopping_hub_shopping_prices_groly}</title>
	<meta name="description" content={t.shopping_hub_product_catalog_and_shopping_price_history} />
</svelte:head>

<div class="min-h-dvh px-4 pt-5 pb-28" style="background: var(--color-bg); color: var(--color-on-surface);">
	<div class="mx-auto w-full max-w-[430px]">
		<header class="mb-6 flex items-center justify-between">
			<div><p class="text-xs font-semibold uppercase tracking-[0.16em]" style="color: var(--color-primary)">Groly</p><h1 class="mt-1 text-2xl font-bold tracking-tight">{t.shopping_hub_shopping_prices}</h1><p class="mt-1 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_your_product_catalog_and_price_history}</p></div>
			<div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: color-mix(in srgb, var(--color-primary) 13%, transparent); color: var(--color-primary)">
				<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L22 7H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></svg>
			</div>
		</header>

		{#if selectedProduct}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedProductId = null}>← {t.shopping_hub_back_to_products}</button>
			<div class="mb-4 flex flex-wrap gap-2">
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={beginProductEdit} disabled={saving}>{t.shopping_hub_edit_product}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => { mergeOpen = !mergeOpen; mergeSearch = ''; showAllMergeTargets = false; mergeTargetId = null; }} disabled={saving}>{t.shopping_hub_merge_with_another_product}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)" aria-expanded={confirmDeleteProductId === selectedProduct.id} onclick={() => confirmDeleteProductId = selectedProduct.id} disabled={saving}>{t.shopping_hub_delete_product}</button>
			</div>
			{#if confirmDeleteProductId === selectedProduct.id}
				<div class="mt-3 rounded-xl p-3" role="alertdialog" aria-labelledby="product-delete-question" style="background: color-mix(in srgb, var(--color-error) 8%, transparent); border: 1px solid color-mix(in srgb, var(--color-error) 30%, transparent)">
					<p id="product-delete-question" class="text-sm">{shoppingProductDeleteConfirm(shown(selectedProduct))}</p>
					<div class="mt-3 flex justify-end gap-2">
						<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={saving} onclick={() => confirmDeleteProductId = null}>{t.shopping_cancel}</button>
						<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-error); color: var(--color-on-error, #fff)" disabled={saving} onclick={deleteProduct}>{saving ? '…' : t.shopping_product_delete_confirm_button}</button>
					</div>
				</div>
			{/if}
			{#if editingProduct}
				<form class="mb-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveProductEdit}>
					<h3 class="font-semibold">{t.shopping_hub_edit_product_details}</h3>
					<label class="block text-xs font-medium" for="edit-product-name">{t.shopping_hub_product_name}</label>
					<input id="edit-product-name" class="hub-input" bind:value={productEditName} maxlength="160" required/>
					<label class="block text-xs font-medium" for="edit-product-locale">{t.shopping_names_base_locale}</label>
					<select id="edit-product-locale" class="hub-input" bind:value={productEditLocale}>{#each PRODUCT_NAME_LOCALES as locale}<option value={locale}>{localeName(locale)}</option>{/each}</select>
					<div class="grid grid-cols-2 gap-2">
						<div><label class="mb-1 block text-xs font-medium" for="edit-product-brand">{t.shopping_hub_brand}</label><input id="edit-product-brand" class="hub-input" bind:value={productEditBrand} maxlength="120"/></div>
						<div><label class="mb-1 block text-xs font-medium" for="edit-product-unit">{t.shopping_hub_unit_package}</label><input id="edit-product-unit" class="hub-input" bind:value={productEditUnit} maxlength="80"/></div>
					</div>
					<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
						<h4 class="text-sm font-semibold">{t.shopping_hub_add_a_price_optional}</h4>
						<div class="grid grid-cols-[1fr_6rem] gap-2"><div><label class="mb-1 block text-xs font-medium" for="edit-product-price">{t.shopping_hub_price}</label><input id="edit-product-price" class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={t.shopping_hub_leave_blank_if_the_price_is}/></div><div><label class="mb-1 block text-xs font-medium" for="edit-product-currency">{t.shopping_currency_label}</label><select id="edit-product-currency" class="hub-input" aria-label={t.shopping_currency_label} value={productEditCurrency} onchange={(e) => productEditCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div></div>
						<div class="grid grid-cols-2 gap-2">
							<div><label class="mb-1 block text-xs font-medium" for="edit-product-store">{t.shopping_hub_store_optional}</label><input id="edit-product-store" class="hub-input" bind:value={productEditStore} maxlength="100"/></div>
							<div><label class="mb-1 block text-xs font-medium" for="edit-product-date">{t.shopping_hub_date_optional}</label><input id="edit-product-date" class="hub-input" type="date" bind:value={productEditDate}/></div>
						</div>
						<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_adding_a_price_creates_a_new}</p>
					</div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_editing_product_details_does_not_change}</p>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingProduct = false}>{t.shopping_hub_cancel}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !productEditName.trim()}>{saving ? '…' : (t.shopping_hub_save_changes)}</button></div>
				</form>
			{/if}
			{#if mergeOpen}
				<section class="mb-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="font-semibold">{t.shopping_hub_choose_the_target_product}</h3>
					<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_the_three_closest_matches_you_can}</p>
					<input class="hub-input mt-3" placeholder={t.shopping_hub_search_the_entire_catalog} bind:value={mergeSearch}/>
					{#each (showAllMergeTargets || mergeSearch ? mergeCandidates : mergeCandidates.slice(0,3)) as candidate}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => mergeTargetId = candidate.product.id} disabled={saving}>
							<span class="min-w-0 flex-1">
								<span class="block truncate text-sm font-semibold">{shown(candidate.product)}</span>
								<span class="block truncate text-xs" style="color: var(--color-on-surface-variant)">{[candidate.product.brand, candidate.product.unit].filter(Boolean).join(' · ') || (t.shopping_hub_no_brand_or_unit)}</span>
								<span class="mt-1 block text-xs" style="color: var(--color-on-surface-variant)">{candidate.product.latestPrice?.storeName ?? (t.shopping_hub_price_without_a_store)} · {candidate.product.latestPrice ? dateTimeText(candidate.product.latestPrice.purchasedAt) : (t.shopping_hub_no_price_history)} · {candidate.product.priceHistory.length} {t.shopping_hub_prices}</span>
							</span>
							<span class="shrink-0 text-right">
								<span class="block text-lg font-bold tabular-nums">{candidate.product.latestPrice ? unitPriceText(candidate.product.latestPrice, candidate.product.unit) : '—'}</span>
								<span class="block text-[10px]" style="color: var(--color-on-surface-variant)">{t.shopping_hub_latest_price}</span>
							</span>
						</button>
					{:else}<p class="py-3 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_no_products_found}</p>{/each}
					{#if !mergeSearch && !showAllMergeTargets && mergeCandidates.length > 3}<button class="mt-2 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => showAllMergeTargets = true}>{t.shopping_hub_show_all_products} ({mergeCandidates.length})</button>{/if}
					{#if mergeTarget && selectedProduct}
						<div class="mt-3 rounded-xl border p-3 space-y-3" style="border-color: var(--color-primary)">
							<div><p class="text-xs font-semibold uppercase tracking-wide" style="color: var(--color-primary)">{t.shopping_hub_merge_preview}</p><p class="mt-1 text-sm">{t.shopping_hub_the_source_product_will_be_deleted}</p></div>
							<div class="grid grid-cols-2 gap-2">
								<div class="rounded-lg p-2" style="background: var(--color-surface)"><p class="text-xs font-semibold">{t.shopping_hub_source}</p><p class="text-sm font-bold">{shown(selectedProduct)}</p><p class="text-xs">{selectedProduct.brand ?? '—'} · {selectedProduct.unit ? unitText(selectedProduct.unit) : '—'}</p><p class="mt-1 text-xs">{selectedProduct.priceHistory.length} {t.shopping_hub_prices} · {(selectedProduct.barcodes ?? []).length} EAN</p></div>
								<div class="rounded-lg p-2" style="background: var(--color-surface)"><p class="text-xs font-semibold">{t.shopping_hub_target}</p><p class="text-sm font-bold">{shown(mergeTarget)}</p><p class="text-xs">{mergeTarget.brand ?? '—'} · {mergeTarget.unit ? unitText(mergeTarget.unit) : '—'}</p><p class="mt-1 text-xs">{mergeTarget.priceHistory.length} {t.shopping_hub_prices} · {(mergeTarget.barcodes ?? []).length} EAN</p></div>
							</div>
							<div><p class="text-xs font-semibold mb-1">{t.shopping_hub_price_history_to_be_merged}</p>
								{#each [...selectedProduct.priceHistory.map(price => ({...price, sourceName: shown(selectedProduct)})), ...mergeTarget.priceHistory.map(price => ({...price, sourceName: shown(mergeTarget)}))].sort((a,b) => b.purchasedAt-a.purchasedAt) as price}
									<div class="flex justify-between gap-2 border-t py-1.5 text-xs" style="border-color: var(--color-outline-variant)"><span class="min-w-0 truncate">{price.sourceName} · {price.storeName ?? (t.shopping_hub_no_store)} · {dateText(price.purchasedAt)}</span><strong class="shrink-0">{unitPriceText(price, selectedProduct?.unit)}</strong></div>
								{:else}<p class="text-xs">{t.shopping_hub_no_saved_prices}</p>{/each}
							</div>
							<div><p class="text-xs font-semibold">{t.shopping_hub_ean_codes_after_merging}</p><p class="text-xs break-all">{[...new Set([...(selectedProduct.barcodes ?? []), ...(mergeTarget.barcodes ?? [])])].join(' · ') || '—'}</p></div>
							<p class="text-xs font-semibold">{t.shopping_hub_total} {selectedProduct.priceHistory.length + mergeTarget.priceHistory.length} {t.shopping_hub_price_observations}</p>
							<div class="flex gap-2"><button class="flex-1 rounded-xl py-2 text-sm" style="background: var(--color-surface)" onclick={() => mergeTargetId = null}>{t.shopping_hub_choose_another}</button><button class="flex-1 rounded-xl py-2 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => void mergeProduct()} disabled={saving}>{saving ? '…' : (t.shopping_hub_confirm_merge)}</button></div>
						</div>
					{/if}
					<button class="mt-3 text-sm" style="color: var(--color-on-surface-variant)" onclick={() => mergeOpen = false}>{t.shopping_hub_cancel}</button>
				</section>
			{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_product_details}</p><h2 class="mt-1 text-xl font-bold">{shown(selectedProduct)}</h2>
				{#if shown(selectedProduct) !== selectedProduct.name}<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingBaseName(selectedProduct.name, localeName(selectedProduct.nameLocale ?? ''))}</p>{/if}
				{#if selectedProduct.brand}<p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedProduct.brand}</p>{/if}
				<div class="mt-3" data-testid="product-category">
					<div class="mb-1 flex items-center justify-between gap-2">
						<label class="text-xs font-medium" for="product-category">{t.shopping_product_category}</label>
						<span class="rounded-full px-2 py-0.5 text-[10px] font-semibold" style="background: var(--color-surface)">{selectedProduct.categorySource === 'manual' ? t.shopping_product_category_manual : selectedProduct.categorySource === 'receipt' ? t.shopping_product_category_receipt : selectedProduct.category ? t.shopping_product_category_auto : t.shopping_product_category_none}</span>
					</div>
					<select id="product-category" class="hub-select w-full" value={selectedProduct.categorySource === 'manual' ? selectedProduct.category ?? '' : ''} disabled={saving} onchange={(event) => void saveProductCategory(event.currentTarget.value)}>
						<option value="">{t.shopping_product_category_detect}{selectedProduct.categorySource !== 'manual' && selectedProduct.category ? ` (${categoryLabel(selectedProduct.category, currentLang())})` : ''}</option>
						{#each MANUAL_CATEGORIES as category (category.key)}<option value={category.key}>{categoryLabel(category.key, currentLang())}</option>{/each}
					</select>
				</div>
				{#if selectedProduct.storeCodes?.length}
					<p class="mt-2 text-[11px]" style="color: var(--color-on-surface-variant)" data-testid="product-store-codes">{t.shopping_product_store_codes}: {selectedProduct.storeCodes.map(entry => `${entry.store}: ${entry.code}`).join(' · ')}</p>
				{/if}
				{#if selectedProduct.barcodes?.length}
					<div class="mt-2"><p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_barcodes_assigned_to_the_product}</p><div class="mt-1 flex flex-wrap gap-1">{#each selectedProduct.barcodes as code}<span class="rounded-lg px-2 py-1 text-xs" style="background: var(--color-surface)">{code}</span>{/each}</div></div>
				{/if}
				<form class="mt-3 flex gap-2" onsubmit={(event) => { event.preventDefault(); void addProductBarcode(); }}>
					<input class="hub-input min-w-0" placeholder={t.shopping_hub_add_another_barcode} bind:value={newProductBarcode} inputmode="numeric" maxlength="14"/>
					<button class="shrink-0 rounded-xl px-3 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !newProductBarcode.trim()}>{t.shopping_hub_add_code}</button>
				</form>
				<div class="mt-4 flex items-end justify-between"><div><p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_latest_unit_price}</p><p class="text-3xl font-bold tabular-nums">{selectedProduct.latestPrice ? unitPriceText(selectedProduct.latestPrice, selectedProduct.unit) : '—'}</p></div>
					{#if priceChange(selectedProduct) !== null}<span class="rounded-full px-3 py-1 text-sm font-semibold" style="background: {priceChange(selectedProduct)! > 0 ? 'color-mix(in srgb, var(--color-error) 12%, transparent)' : priceChange(selectedProduct)! < 0 ? 'color-mix(in srgb, #16a34a 12%, transparent)' : 'var(--color-surface)'}; color: {priceChange(selectedProduct)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(selectedProduct)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(selectedProduct)!), selectedProduct.priceHistory[0].currency)}</span>{/if}
				</div>
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{selectedProduct.latestPrice?.storeName ?? '—'} · {selectedProduct.latestPrice ? dateTimeText(selectedProduct.latestPrice.purchasedAt) : '—'}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)" aria-labelledby="product-names-title">
				<h3 id="product-names-title" class="font-semibold">{t.shopping_names_title}</h3>
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_names_hint}</p>
				<form class="mt-1" data-testid="product-names-form" onsubmit={(event) => { event.preventDefault(); void saveProductNames(event.currentTarget); }}>
				{#each nameLocales as locale (`${selectedProduct.id}-${locale}`)}
					{@const base = locale === selectedProduct.nameLocale}
					{@const entry = base ? { name: selectedProduct.name, source: 'base' as const } : selectedProduct.names.find(item => item.locale === locale)}
					<div class="mt-3">
						<div class="mb-1 flex items-center justify-between gap-2">
							<label class="text-xs font-medium" for={`product-name-${locale}`}>{localeName(locale)}</label>
							<span class="rounded-full px-2 py-0.5 text-[10px] font-semibold" style="background: var(--color-surface)" data-testid="product-name-status">{entry ? (entry.source === 'base' ? t.shopping_names_base : entry.source === 'manual' ? t.shopping_names_manual : t.shopping_names_auto) : t.shopping_names_missing}</span>
						</div>
						<div class="flex gap-2">
							<input id={`product-name-${locale}`} name={`name-${locale}`} class="hub-input min-w-0" value={entry?.name ?? ''} placeholder={entry ? '' : t.shopping_names_no_translation} maxlength="160" required={base}/>
							{#if entry?.source === 'manual'}<button type="button" class="shrink-0 rounded-xl px-3 text-xs font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={saving} onclick={() => resetProductName(locale)}>{t.shopping_names_reset}</button>{/if}
						</div>
					</div>
				{/each}
					<div class="mt-3 flex flex-wrap gap-2">
						<button class="rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} data-testid="product-names-save">{t.shopping_names_save}</button>
						<button type="button" class="rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={saving || filling} data-testid="product-names-fill" onclick={() => fillTranslations(selectedProduct!.id)}>{filling ? '…' : t.shopping_names_fill_missing}</button>
					</div>
				</form>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="font-semibold">{t.shopping_hub_compare_prices_by_store}</h3>
				{#if bestStorePrice}
					<div class="mt-3 rounded-xl p-3" style="background: color-mix(in srgb, #16a34a 10%, var(--color-surface))">
						<p class="text-xs font-semibold" style="color: #16a34a">{t.shopping_hub_lowest_known_price}</p>
						<div class="mt-1 flex items-baseline justify-between gap-2"><strong class="text-2xl tabular-nums">{money(bestStorePrice.latestPrice, bestStorePrice.currency)}</strong><span class="text-sm font-semibold">{bestStorePrice.store}</span></div>
						<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{dateText(bestStorePrice.date)} · {bestStorePrice.observations} {t.shopping_hub_recorded_prices} · / {bestStorePrice.unit}</p>
					</div>
					<div class="mt-2 space-y-1">
						{#each storeComparisons as comparison}
							<div class="flex items-center justify-between gap-3 border-t py-2" style="border-color: var(--color-outline-variant)">
								<div class="min-w-0"><p class="truncate text-sm font-medium">{comparison.store}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateText(comparison.date)} · {comparison.observations} {t.shopping_hub_prices}</p></div>
								<strong class="shrink-0 tabular-nums">{money(comparison.latestPrice, comparison.currency)} / {comparison.unit}</strong>
							</div>
						{/each}
					</div>
				{:else}
					<p class="mt-2 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_save_prices_with_a_store_name}</p>
				{/if}
				<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_this_comparison_uses_only_your_saved}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<div class="flex items-center justify-between gap-2"><h3 class="font-semibold">{t.shopping_hub_price_history}</h3><select class="hub-select" bind:value={chartRange}><option value="all">{t.shopping_hub_all_history}</option><option value="30">{t.shopping_hub_30_days}</option><option value="90">{t.shopping_hub_3_months}</option><option value="180">{t.shopping_hub_6_months}</option><option value="365">{t.shopping_hub_1_year}</option></select></div>
				{#if chartHistory.length === 0}<p class="py-8 text-center text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_no_data_for_the_selected_period}</p>
				{:else}
					<div class="mt-4">
						<svg viewBox="0 0 300 112" role="img" aria-label={t.shopping_hub_price_history_line_chart} class="w-full overflow-visible">
							<line x1="12" y1="20" x2="288" y2="20" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="56" x2="288" y2="56" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="92" x2="288" y2="92" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/>
							{#if chartHistory.length > 1}<polyline points={chartPoints} fill="none" stroke="var(--color-primary)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>{/if}
							{#each chartHistory as price, i}
								{@const coords = chartPoints.split(' ')[i]?.split(',') ?? ['50','50']}
								<circle cx={coords[0]} cy={coords[1]} r="4" fill="var(--color-primary)" stroke="var(--color-surface-container)" stroke-width="2"><title>{unitPriceText(price, selectedProduct.unit)} · {price.storeName ?? '—'} · {dateTimeText(price.purchasedAt)}</title></circle>
							{/each}
						</svg>
						<div class="mt-2 flex justify-between text-[10px]" style="color: var(--color-on-surface-variant)"><span>{dateText(chartHistory[0].purchasedAt)}</span><span>{dateText(chartHistory[chartHistory.length - 1].purchasedAt)}</span></div>
						{#if chartHistory.length === 1}<p class="mt-2 text-center text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_add_another_purchase_to_see_the}</p>{/if}
					</div>
				{/if}
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="mb-2 font-semibold">{t.shopping_hub_previous_purchases}</h3>
				{#each selectedProduct.priceHistory as price}
					<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div><p class="text-sm font-medium">{price.storeName ?? (t.shopping_hub_unknown_store)}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(price.purchasedAt)} · {qty(price.quantity)} {unitText(price.unit ?? selectedProduct.unit)}</p></div><p class="text-sm font-bold tabular-nums">{unitPriceText(price, selectedProduct.unit)}</p></div>
				{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_no_price_history_2}</p>{/each}
			</section>
		{:else if selectedReceipt}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedReceiptId = null}>← {t.shopping_hub_back_to_receipts}</button>
			{#if error}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			{#if categoryConflicts.length}
				<section class="mb-3 rounded-2xl p-3 text-sm" style="background: var(--color-surface-container)" aria-labelledby="category-questions-title" data-testid="category-questions">
					<h3 id="category-questions-title" class="font-semibold">{t.shopping_category_questions_title}</h3>
					{#each categoryConflicts as conflict (conflict.productId)}
						<div class="mt-2 border-t pt-2" style="border-color: var(--color-outline-variant)">
							<p class="text-xs">{shoppingCategoryConflict(shown(data.products.find(product => product.id === conflict.productId) ?? { name: conflict.productName, nameLocale: null, names: [] }), categoryLabel(conflict.current, currentLang()), categoryLabel(conflict.proposed, currentLang()))}</p>
							<div class="mt-1 flex flex-wrap gap-2">
								<button type="button" class="rounded-lg px-2 py-1 text-xs font-semibold" style="background: var(--color-surface); color: var(--color-primary)" disabled={saving} onclick={() => void answerCategoryConflict(conflict, false)}>{t.shopping_category_keep}</button>
								<button type="button" class="rounded-lg px-2 py-1 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} onclick={() => void answerCategoryConflict(conflict, true)}>{t.shopping_category_use_receipt}</button>
							</div>
						</div>
					{/each}
				</section>
			{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(selectedReceipt.purchasedAt)}</p><h2 class="mt-1 text-xl font-bold">{selectedReceipt.storeName ?? (t.shopping_hub_shopping)}</h2>{#if selectedReceipt.receiptNumber}<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)" data-testid="receipt-number">{t.shopping_scan_receipt_number}: <span class="font-mono">{selectedReceipt.receiptNumber}</span></p>{/if}
				<div class="mt-3 flex items-center justify-between gap-3"><div><p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedReceipt.itemCount} {t.shopping_hub_items}</p><strong>{selectedReceipt.total === null ? '—' : money(selectedReceipt.total, selectedReceipt.currency)}</strong></div>
					<div class="flex shrink-0 gap-2">
						<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => beginReceiptEdit(selectedReceipt)}>{t.shopping_hub_edit_receipt}</button>
						<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)" aria-expanded={confirmDeleteReceiptId === selectedReceipt.id} onclick={() => confirmDeleteReceiptId = selectedReceipt.id}>{t.shopping_receipt_delete}</button>
					</div>
				</div>
				{#if confirmDeleteReceiptId === selectedReceipt.id}
					<div class="mt-3 rounded-xl p-3" role="alertdialog" aria-labelledby="receipt-delete-question" style="background: color-mix(in srgb, var(--color-error) 8%, transparent); border: 1px solid color-mix(in srgb, var(--color-error) 30%, transparent)">
						<p id="receipt-delete-question" class="text-sm">{t.shopping_receipt_delete_confirm}</p>
						<div class="mt-3 flex justify-end gap-2">
							<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={saving} onclick={() => confirmDeleteReceiptId = null}>{t.shopping_cancel}</button>
							<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-error); color: var(--color-on-error, #fff)" disabled={saving} onclick={() => deleteReceipt(selectedReceipt.id)}>{t.shopping_receipt_delete_confirm_button}</button>
						</div>
					</div>
				{/if}
			</section>
			{#if editingReceiptId === selectedReceipt.id}
				<form class="mt-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveReceiptEdit}>
					<h3 class="font-semibold">{t.shopping_hub_edit_receipt_details}</h3>
					<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" aria-label={t.shopping_hub_store} placeholder={t.shopping_hub_store} bind:value={receiptEditStoreName}/><select id="edit-receipt-currency" class="hub-input" aria-label={t.shopping_currency_label} bind:value={receiptEditCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="edit-receipt-date">{t.shopping_hub_purchase_date}</label><input id="edit-receipt-date" class="hub-input" type="date" bind:value={receiptEditDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="edit-receipt-time">{t.shopping_hub_time}</label><input id="edit-receipt-time" class="hub-input" type="time" bind:value={receiptEditTime} required/></div></div>
					<div><label class="mb-1 block text-xs font-medium" for="edit-receipt-number">{t.shopping_scan_receipt_number}</label><input id="edit-receipt-number" class="hub-input" bind:value={receiptEditNumber} maxlength="64" autocomplete="off"/></div>
					<label class="block text-xs font-medium" for="edit-receipt-lines">{t.shopping_hub_items_put_the_price_at_the}</label>
					<textarea id="edit-receipt-lines" class="hub-input min-h-40 resize-y" bind:value={receiptEditLines} required></textarea>
					{#if receiptEditPriceWarnings.length}
						<div class="rounded-xl p-3 space-y-2" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent); color: var(--color-on-surface)">
							<p class="text-sm font-semibold">{t.shopping_hub_warning_unusual_price}</p>
							{#each receiptEditPriceWarnings as entry}
								<p class="text-xs">{entry.name}: {money(entry.warning!.currentUnitPrice, entry.warning!.currency)} / {t.shopping_hub_previously} {money(entry.warning!.previousUnitPrice, entry.warning!.currency)} ({entry.warning!.change > 0 ? '+' : ''}{Math.round(entry.warning!.change * 100)}%). {t.shopping_hub_you_can_still_save}</p>
							{/each}
						</div>
					{/if}
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingReceiptId = null}>{t.shopping_hub_cancel}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (t.shopping_hub_save_changes)}</button></div>
				</form>
			{:else}
				<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="mb-2 font-semibold">{t.shopping_hub_receipt_items}</h3>
					{#each selectedReceipt.items as item}
						<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{item.productName ?? t.shopping_unknown_product}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{qty(item.quantity)} {unitText(item.unit)} × {money(perUnit(item), item.currency)}</p></div><p class="shrink-0 text-sm font-bold">{money(item.price, item.currency)}</p></div>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_no_saved_items}</p>{/each}
				</section>
			{/if}
		{:else}
			<nav class="mb-5 grid grid-cols-3 gap-1 rounded-2xl p-1" style="background: var(--color-surface-container)" data-testid="hub-tabs">
				{#each HUB_TABS as tab (tab.id)}
					<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === tab.id ? 'var(--color-surface)' : 'transparent'} aria-current={section === tab.id ? 'page' : undefined} onclick={() => section = tab.id}>{t[tab.label]}</button>
				{/each}
			</nav>
			{#if error}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			{#if categoryConflicts.length}
				<section class="mb-3 rounded-2xl p-3 text-sm" style="background: var(--color-surface-container)" aria-labelledby="category-questions-title" data-testid="category-questions">
					<h3 id="category-questions-title" class="font-semibold">{t.shopping_category_questions_title}</h3>
					{#each categoryConflicts as conflict (conflict.productId)}
						<div class="mt-2 border-t pt-2" style="border-color: var(--color-outline-variant)">
							<p class="text-xs">{shoppingCategoryConflict(shown(data.products.find(product => product.id === conflict.productId) ?? { name: conflict.productName, nameLocale: null, names: [] }), categoryLabel(conflict.current, currentLang()), categoryLabel(conflict.proposed, currentLang()))}</p>
							<div class="mt-1 flex flex-wrap gap-2">
								<button type="button" class="rounded-lg px-2 py-1 text-xs font-semibold" style="background: var(--color-surface); color: var(--color-primary)" disabled={saving} onclick={() => void answerCategoryConflict(conflict, false)}>{t.shopping_category_keep}</button>
								<button type="button" class="rounded-lg px-2 py-1 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} onclick={() => void answerCategoryConflict(conflict, true)}>{t.shopping_category_use_receipt}</button>
							</div>
						</div>
					{/each}
				</section>
			{/if}
			{#if section === 'overview'}
				<div class="mb-5 grid grid-cols-3 gap-2">
					{#each [{ label: t.shopping_hub_products, value: data.stats.productCount }, { label: t.shopping_hub_prices_2, value: data.stats.priceCount }, { label: t.shopping_hub_receipts, value: data.stats.receiptCount }] as stat}
						<div class="rounded-2xl p-3" style="background: var(--color-surface-container)"><p class="text-[11px]" style="color: var(--color-on-surface-variant)">{stat.label}</p><p class="mt-1 text-2xl font-bold tabular-nums">{stat.value}</p></div>
					{/each}
				</div>
				{#if sharedData.products.length || sharedData.prices.length || sharedData.receipts.length || sharedData.history.length}
					<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
						<h2 class="font-semibold">{t.shopping_hub_shared_by_other_users}</h2>
						<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_only_data_that_owners_have_agreed}</p>
						{#if importAvailable > 0}
							<div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl p-3" style="background: color-mix(in srgb, var(--color-primary) 8%, transparent)">
								<p class="text-sm">{shoppingImportAvailable(importAvailable)}</p>
								<button type="button" class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} onclick={importSharedProducts}>{t.shopping_import_shared_button}</button>
							</div>
						{/if}
						{#if sharedData.products.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{t.shopping_hub_shared_catalog} ({sharedData.products.length})</h3>
								{#each sharedData.products as product}
									<div class="border-t py-2" style="border-color: var(--color-outline-variant)"><p class="text-sm font-medium">{shown(product)}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit, product.sourceUsername].filter(Boolean).join(' · ')}</p></div>
								{/each}
							</div>
						{/if}
						{#if sharedData.prices.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{t.shopping_hub_recently_shared_prices} ({sharedData.prices.length})</h3>
								{#each sharedData.prices as price}
									<div class="flex justify-between gap-3 border-t py-2" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{price.productName ?? t.shopping_unknown_product}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{price.sourceUsername ?? ''} · {price.storeName ?? '—'} · {dateText(price.purchasedAt)}</p></div><strong class="shrink-0 text-sm">{unitPriceText(price)}</strong></div>
								{/each}
							</div>
						{/if}
						{#if sharedData.receipts.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{t.shopping_hub_shared_receipts} ({sharedData.receipts.length})</h3>
								{#each sharedData.receipts as receipt}
									<div class="border-t py-2" style="border-color: var(--color-outline-variant)"><div class="flex justify-between gap-2"><p class="text-sm font-medium">{receipt.storeName ?? (t.shopping_hub_shopping)} · {receipt.sourceUsername ?? ''}</p><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total, receipt.currency)}</strong></div><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.items.length} {t.shopping_hub_items}</p>{#each receipt.items as item}<p class="ml-2 mt-1 text-xs">{item.productName ?? t.shopping_unknown_product} · {money(perUnit(item), receipt.currency)} × {qty(item.quantity)}</p>{/each}</div>
								{/each}
							</div>
						{/if}
						{#if sharedData.history.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{t.shopping_hub_shared_purchase_history} ({sharedData.history.length})</h3>
								{#each sharedData.history.slice(0, 20) as entry}
									<div class="flex justify-between gap-2 border-t py-1.5" style="border-color: var(--color-outline-variant)"><span class="min-w-0 truncate text-xs">{entry.productName ?? t.shopping_unknown_product} · {entry.sourceUsername ?? ''} · {dateText(entry.purchasedAt)}</span><strong class="shrink-0 text-xs">{unitPriceText(entry)}</strong></div>
								{/each}
							</div>
						{/if}
					</section>
				{/if}
				<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h2 class="font-semibold">{t.shopping_hub_recent_receipts}</h2>
					<div class="mt-3 grid grid-cols-2 gap-2"><input class="hub-input" placeholder={t.shopping_hub_search_stores} bind:value={receiptSearch}/><select class="hub-select" bind:value={receiptRange}><option value="all">{t.shopping_hub_all_dates}</option><option value="7">{t.shopping_hub_7_days}</option><option value="30">{t.shopping_hub_30_days}</option><option value="90">{t.shopping_hub_3_months}</option><option value="365">{t.shopping_hub_1_year}</option></select></div>
					{#if loading}<p class="py-5 text-center text-sm">{t.shopping_hub_loading}</p>{:else}
						{#each filteredReceipts as receipt}
							<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedReceiptId = receipt.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{receipt.storeName ?? (t.shopping_hub_shopping)}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.itemCount} {t.shopping_hub_products_2}</p></div><div class="flex shrink-0 items-center gap-2"><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total, receipt.currency)}</strong><span style="color: var(--color-on-surface-variant)">›</span></div></button>
						{:else}<p class="py-5 text-center text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_hub_no_matching_receipts}</p>{/each}
					{/if}
				</section>

			{:else if section === 'estimate'}
				{#if estimateLists?.length}
					<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)" aria-labelledby="hub-estimate-title">
						<div class="mb-2 flex items-center justify-between gap-2">
							<h2 id="hub-estimate-title" class="font-semibold">{t.shopping_estimate_hub_title}</h2>
							<select class="hub-select max-w-[180px]" aria-label={t.shopping_estimate_pick_list} bind:value={estimateListId}>
								{#each estimateLists as list (list.id)}<option value={list.id}>{list.name} ({list.openCount})</option>{/each}
							</select>
						</div>
						{#if hubEstimate}
							<ListEstimatePanel estimate={hubEstimate} storesOpen />
							{#if hubEstimate.lines.length}
								<ul class="mt-3 flex flex-col">
									{#each hubEstimate.lines as line (line.itemId)}
										<li class="border-t pt-2" style="border-color: var(--color-outline-variant)">
											<p class="flex items-center gap-2 truncate px-4 text-sm font-medium">{#if estimateCategory(line)}{@const category = getCategoryByKey(estimateCategory(line))}<svg class="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={category.color} stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-testid="estimate-category-icon">{@html category.svgContent}</svg>{/if}<span class="truncate">{#if line.quantityInfo}<span class="tabular-nums" style="color: var(--color-on-surface-variant)">{localizeQuantityText(line.quantityInfo, unitLabels())} ·</span>{' '}{/if}<span data-testid="estimate-line-name">{estimateLineName(line, currentLang())}</span></span></p>
											<EstimateLineInfo {line} estimate={hubEstimate} />
										</li>
									{/each}
								</ul>
							{/if}
						{:else if hubEstimateLoading}
							<p class="py-3 text-center text-sm">{t.shopping_hub_loading}</p>
						{/if}
					</section>
				{:else if estimateLists}
					<p class="mb-5 text-sm" style="color: var(--color-on-surface-variant)">{t.shopping_estimate_no_lists}</p>
				{/if}
			{:else if section === 'products'}
				{#if addProductOpen}
					<form class="mb-5 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addProduct}>
						<div class="flex items-center justify-between"><h2 class="font-semibold">{t.shopping_hub_add_product}</h2><button type="button" class="text-sm" style="color: var(--color-primary)" onclick={() => addProductOpen = false}>{t.shopping_hub_cancel}</button></div>
						<input class="hub-input" placeholder={t.shopping_hub_product_name_2} bind:value={productName} maxlength="160" required/>
						<div class="grid grid-cols-2 gap-2"><input class="hub-input" placeholder={t.shopping_hub_brand} bind:value={productBrand}/><input class="hub-input" placeholder={t.shopping_hub_unit_e_g_1_l} bind:value={productUnit}/></div>
						<div class="flex gap-2"><input class="hub-input" placeholder={t.shopping_hub_barcode_optional} bind:value={productBarcode} inputmode="numeric"/>
							<button type="button" class="shrink-0 rounded-xl px-3 text-xs font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => barcodeScannerOpen = true}>{t.shopping_hub_scan_ean}</button>
						</div>
						<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
							<h3 class="text-sm font-semibold">{t.shopping_hub_current_price_optional}</h3>
							<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={t.shopping_price_optional_placeholder}/><select id="new-product-currency" class="hub-input" aria-label={t.shopping_currency_label} value={productEditCurrency} onchange={(e) => productEditCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
							<div class="grid grid-cols-2 gap-2"><input class="hub-input" bind:value={productEditStore} placeholder={t.shopping_hub_store_optional}/><input class="hub-input" type="date" bind:value={productEditDate} aria-label={t.shopping_hub_price_date}/></div>
							<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_adding_a_price_saves_a_new}</p>
						</div>
						<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (t.shopping_hub_add_to_catalog)}</button>
					</form>
				{/if}
				<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)" aria-labelledby="catalog-review-title" data-testid="catalog-review">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h2 id="catalog-review-title" class="font-semibold">{t.shopping_catalog_review_title}{mergeSuggestions.length ? ` (${mergeSuggestions.length})` : ''}</h2>
						<div class="flex w-full flex-wrap gap-2">
							<button type="button" class="rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={reviewing} onclick={() => reviewCatalog({ action: 'run' })}>{t.shopping_catalog_review_run}</button>
							<button type="button" class="rounded-xl px-3 py-2 text-xs font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={filling} data-testid="catalog-fill-translations" onclick={() => fillTranslations()}>{filling ? '…' : t.shopping_names_fill_missing}</button>
						</div>
					</div>
					{#if sureCount > 0}
						<div class="mt-2 rounded-xl p-2" style="background: var(--color-surface)" data-testid="merge-all-sure">
							{#if confirmMergeSure}
								<p class="text-xs">{shoppingMergeAllSureConfirm(sureCount)}</p>
								<div class="mt-2 flex gap-2">
									<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={reviewing} onclick={() => reviewCatalog({ action: 'merge_high' })}>{t.shopping_merge_confirm}</button>
									<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold" style="background: var(--color-surface-container); color: var(--color-on-surface)" onclick={() => confirmMergeSure = false}>{t.shopping_cancel}</button>
								</div>
							{:else}
								<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={reviewing} onclick={() => confirmMergeSure = true}>{shoppingMergeAllSure(sureCount)}</button>
							{/if}
						</div>
					{/if}
					<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_catalog_review_hint}</p>
					{#each mergeSuggestions as pair (`${pair.a.id}|${pair.b.id}`)}
						<div class="mt-2 border-t pt-2" style="border-color: var(--color-outline-variant)">
							<p class="text-sm font-medium">{pair.a.name} ↔ {pair.b.name}</p>
							<p class="text-xs" style="color: var(--color-on-surface-variant)"><span class="mr-1 rounded-full px-2 py-0.5 text-[10px] font-semibold" style="background: {pair.confidence === 'high' ? 'color-mix(in srgb, #16a34a 18%, var(--color-surface))' : 'var(--color-surface)'}" data-testid="merge-confidence">{pair.confidence === 'high' ? t.shopping_merge_confidence_high : t.shopping_merge_confidence_medium}</span>{REVIEW_REASONS[pair.reason]?.() ?? ''}</p>
							<div class="mt-1 flex gap-2">
								<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={reviewing} onclick={() => mergeSuggested(pair)}>{t.shopping_catalog_review_merge}</button>
								<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-surface); color: var(--color-on-surface)" disabled={reviewing} onclick={() => reviewCatalog({ action: 'reject', productIds: [pair.a.id, pair.b.id] })}>{t.shopping_catalog_review_reject}</button>
							</div>
						</div>
					{:else}
						<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_catalog_review_none}</p>
					{/each}
				</section>
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
					<div class="mb-2 flex flex-wrap items-center justify-between gap-2"><h2 class="font-semibold">{t.shopping_hub_product_catalog} ({data.products.length})</h2><div class="grid w-full grid-cols-2 gap-2"><select aria-label={t.shopping_hub_product_date_range} class="hub-select" bind:value={productRange}><option value="all">{t.shopping_hub_all}</option><option value="7">{t.shopping_hub_7_days}</option><option value="30">{t.shopping_hub_30_days}</option><option value="90">{t.shopping_hub_3_months}</option><option value="180">{t.shopping_hub_6_months}</option><option value="365">{t.shopping_hub_1_year}</option></select>
						<select aria-label={t.shopping_order_label} class="hub-select" data-testid="catalog-order" value={catalogOrder} onchange={(e) => chooseCatalogOrder(e.currentTarget.value as CatalogOrder)}>{#each CATALOG_ORDERS as order}<option value={order}>{CATALOG_ORDER_LABELS[order]()}</option>{/each}</select></div></div>
					<div class="relative mb-2">
						<input class="hub-input pr-10" type="search" placeholder={t.shopping_product_search} aria-label={t.shopping_product_search} data-testid="product-search" bind:value={productSearch} autocomplete="off"/>
						{#if productSearch}<button type="button" class="absolute right-2 top-1/2 -translate-y-1/2 rounded-full px-2 text-lg leading-none" style="color: var(--color-on-surface-variant)" aria-label={t.shopping_product_search_clear} data-testid="product-search-clear" onclick={() => productSearch = ''}>×</button>{/if}
					</div>
					<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
						<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" aria-pressed={selectMode} data-testid="merge-select-mode" onclick={toggleSelectMode}>{selectMode ? t.shopping_merge_select_cancel : t.shopping_merge_select_mode}</button>
						{#if selectMode && selectedProducts.length >= 2}
							<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} data-testid="merge-selected" onclick={() => mergeSelectedOpen = true}>{shoppingMergeSelected(selectedProducts.length)}</button>
						{/if}
					</div>
					{#if selectMode && mergeSelectedOpen && selectedProducts.length >= 2 && chosenMergeTarget}
						<div class="mb-2 rounded-xl p-3" style="background: var(--color-surface)" data-testid="merge-selected-confirm">
							<label class="mb-1 block text-xs font-medium" for="merge-selected-target">{t.shopping_merge_selected_target}</label>
							<select id="merge-selected-target" class="hub-select w-full" value={chosenMergeTarget.id} onchange={(e) => mergeSelectedTarget = e.currentTarget.value}>
								{#each selectedProducts as product (product.id)}<option value={product.id}>{shown(product)} ({product.priceHistory.length} {t.shopping_hub_prices})</option>{/each}
							</select>
							<p class="mt-2 text-xs">{shoppingMergeSelectedConfirm(selectedProducts.length, shown(chosenMergeTarget))}</p>
							<div class="mt-2 flex gap-2">
								<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} onclick={() => void mergeSelected()}>{saving ? '…' : t.shopping_merge_confirm}</button>
								<button type="button" class="rounded-xl px-3 py-1.5 text-xs font-semibold" style="background: var(--color-surface-container); color: var(--color-on-surface)" onclick={() => mergeSelectedOpen = false}>{t.shopping_cancel}</button>
							</div>
						</div>
					{/if}
					<div class="hub-product-list" aria-label={t.shopping_hub_product_catalog_list}>
						{#each visibleProducts as product (product.id)}
							<div class="flex items-center gap-2 border-t" style="border-color: var(--color-outline-variant)">
							{#if selectMode}<input type="checkbox" class="h-5 w-5 shrink-0" aria-label={shoppingMergeSelectProduct(shown(product))} data-testid="merge-select-checkbox" checked={selectedForMerge.includes(product.id)} onchange={() => toggleForMerge(product.id)}/>{/if}
							<button class="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 text-left" onclick={() => selectMode ? toggleForMerge(product.id) : selectedProductId = product.id}><div class="flex min-w-0 items-center gap-2">{#if product.category}{@const category = getCategoryByKey(product.category)}<svg class="shrink-0" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={category.color} stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label={categoryLabel(product.category, currentLang())} data-testid="product-category-icon">{@html category.svgContent}</svg>{/if}<div class="min-w-0"><p class="truncate text-sm font-medium">{shown(product)}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit ? unitText(product.unit) : null].filter(Boolean).join(' · ')}</p></div></div><div class="shrink-0 text-right"><p class="text-sm font-semibold">{product.latestPrice ? unitPriceText(product.latestPrice, product.unit) : '—'}</p>{#if priceChange(product) !== null}<p class="text-xs font-semibold" style="color: {priceChange(product)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(product)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(product)!), product.priceHistory[0].currency)}</p>{/if}</div></button>
							</div>
						{:else}<p class="py-4 text-sm">{productSearch.trim() ? t.shopping_product_search_none : t.shopping_hub_no_products_in_the_selected_period}</p>{/each}
					</div>
				</section>
			{:else}
				<div class="mb-3"><ReceiptScan products={scanProducts} receipts={data.receipts} fallbackCurrency={receiptCurrency} bind:active={scanPreviewOpen} onSaved={receiptScanned} onImported={loadData} shared={sharedReceipt}/></div>
				{#if !scanPreviewOpen}
				<form class="space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addReceipt}>
					<div class="flex items-center justify-between gap-2"><h2 class="font-semibold">{t.shopping_hub_add_receipt}</h2><button type="button" class="text-sm font-medium" style="color: var(--color-primary)" onclick={() => section = 'overview'}>← {t.shopping_hub_receipts}</button></div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.shopping_hub_prototype_version_enter_items_manually_receipt}</p>
					<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" placeholder={t.shopping_hub_store_e_g_e_leclerc} bind:value={storeName}/><select id="receipt-currency" class="hub-input" aria-label={t.shopping_currency_label} value={receiptCurrency} onchange={(e) => receiptCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="receipt-date">{t.shopping_hub_purchase_date}</label><input id="receipt-date" class="hub-input" type="date" bind:value={receiptDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="receipt-time">{t.shopping_hub_purchase_time}</label><input id="receipt-time" class="hub-input" type="time" bind:value={receiptTime} required/></div></div>
					<label class="block text-xs font-medium" for="receipt-lines">{t.shopping_hub_receipt_items}</label><textarea id="receipt-lines" class="hub-input min-h-36 resize-y" bind:value={receiptLines} placeholder={t.shopping_hub_semi_skimmed_milk_1_l_1} required></textarea>
					{#if receiptPriceWarnings.length}
						<div class="rounded-xl p-3 space-y-2" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent); color: var(--color-on-surface)">
							<p class="text-sm font-semibold">{t.shopping_hub_warning_unusual_price}</p>
							{#each receiptPriceWarnings as entry}
								<p class="text-xs">{entry.name}: {money(entry.warning!.currentUnitPrice, entry.warning!.currency)} / {t.shopping_hub_previously} {money(entry.warning!.previousUnitPrice, entry.warning!.currency)} ({entry.warning!.change > 0 ? '+' : ''}{Math.round(entry.warning!.change * 100)}%). {t.shopping_hub_you_can_still_save}</p>
							{/each}
						</div>
					{/if}
					<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{t.shopping_hub_format_product_name_optional_quantity_and}</p>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (t.shopping_hub_save_receipt_and_prices)}</button>
				</form>
				{/if}
				{#if !scanPreviewOpen}
				<div class="mt-3"><PortabilityImport receipts={data.receipts} fallbackCurrency={receiptCurrency} onImported={loadData}/></div>
				{/if}
			{/if}
		{/if}
	</div>
</div>
{#if barcodeScannerOpen}<BarcodeScanner rawMode onFound={handleShoppingBarcode} onClose={() => barcodeScannerOpen = false}/>{/if}

<AppBottomNav activeTab="shopping" showFab={section === 'overview' || section === 'products'} fabLabel={section === 'overview' ? (t.shopping_hub_add_receipt) : (t.shopping_hub_add_product)} onFabTap={() => { if (section === 'overview') { section = 'receipt'; selectedReceiptId = null; } else if (section === 'products') { addProductOpen = true; } }}/>
<style>
	.hub-product-list{max-height:62vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-gutter:stable}.hub-input,.hub-select{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.hub-input:focus,.hub-select:focus{outline:2px solid var(--color-primary);outline-offset:1px}
</style>

