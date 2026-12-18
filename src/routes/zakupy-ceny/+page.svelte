<script lang="ts">
	import { onMount } from 'svelte';
	import { currentLang } from '#lib/i18n.svelte';
	import { shoppingHubText } from '#lib/shoppingHubI18n';
	import { normalizeProductText } from '#lib/productText';
	import { t, shoppingImportAvailable, shoppingImportDone } from '#lib/i18n.svelte';
	import { shoppingErrorText } from '#lib/shoppingErrors';
	import { SHOPPING_CURRENCIES, defaultShoppingCurrency, formatMoney, formatQuantity, parseShoppingCurrency, unitPrice, type ShoppingCurrency } from '#lib/shoppingMoney';
	import { displayDate, displayTime } from '#lib/dateDisplay';
	import AppBottomNav from '#lib/components/AppBottomNav.svelte';
	import BarcodeScanner from '#lib/components/BarcodeScanner.svelte';

	type Price = { id: string; productId: string; receiptId: string | null; price: number; quantity: number; unit: string | null; storeName: string | null; purchasedAt: number; createdAt: number; currency: string };
	type Product = { id: string; name: string; brand: string | null; barcode: string | null; barcodes?: string[]; unit: string | null; createdAt: number; latestPrice: Price | null; priceHistory: Price[] };
	type ReceiptItem = Price & { productName: string | null };
	type Receipt = { id: string; storeName: string | null; purchasedAt: number; total: number | null; currency: string; source: string; itemCount: number; items: ReceiptItem[] };
	type HubData = { products: Product[]; receipts: Receipt[]; stats: { productCount: number; priceCount: number; receiptCount: number } };

	let data = $state<HubData>({ products: [], receipts: [], stats: { productCount: 0, priceCount: 0, receiptCount: 0 } });
	type SharedProduct = { name: string; brand: string | null; unit: string | null; sourceUsername: string | null; barcodes: string[] };
	// Exactly the fields /api/shopping-hub/shared returns for other users' prices.
	type SharedPrice = { price: number; quantity: number; unit: string | null; storeName: string | null; currency: string; purchasedAt: number; productName: string | null; sourceUsername: string | null };
	type SharedReceipt = { storeName: string | null; purchasedAt: number; total: number | null; currency: string; itemCount: number; sourceUsername: string | null; items: SharedPrice[] };
	let sharedData = $state<{ products: SharedProduct[]; prices: SharedPrice[]; receipts: SharedReceipt[]; history: SharedPrice[] }>({ products: [], prices: [], receipts: [], history: [] });
	let loading = $state(true);
	let saving = $state(false);
	let error = $state('');
	let notice = $state('');
	let section = $state<'overview' | 'products' | 'receipt'>('overview');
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
	let productEditBrand = $state('');
	let productEditUnit = $state('');
	let productEditPrice = $state('');
	let productEditStore = $state('');
	let productEditDate = $state('');
	let selectedReceiptId = $state<string | null>(null);
	let editingReceiptId = $state<string | null>(null);
	let receiptEditStoreName = $state('');
	let receiptEditDate = $state('');
	let receiptEditTime = $state('');
	let receiptEditLines = $state('');
	let receiptSearch = $state('');
	let receiptRange = $state('all');
	let productRange = $state('30');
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
	let importAvailable = $state(0);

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
	const dateText = (value: number) => displayDate(new Date(value), { day: 'numeric', month: 'short', year: 'numeric' }, currentLang());
	const dateTimeText = (value: number) => `${dateText(value)} · ${displayTime(value, currentLang())}`;
	const dateInput = (value: number) => localDate(new Date(value));
	const selectedProduct = $derived(data.products.find(product => product.id === selectedProductId) ?? null);
	const mergeCandidates = $derived.by(() => {
		if (!selectedProduct) return [];
		const source = selectedProduct.name.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
		return data.products.filter(product => product.id !== selectedProduct.id)
			.map(product => ({ product, score: source.filter(token => product.name.toLocaleLowerCase().includes(token)).length / Math.max(source.length, 1) }))
			.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
			.filter(item => !mergeSearch || item.product.name.toLocaleLowerCase().includes(mergeSearch.toLocaleLowerCase()) || (item.product.brand ?? '').toLocaleLowerCase().includes(mergeSearch.toLocaleLowerCase()));
	});
	const mergeTarget = $derived(data.products.find(product => product.id === mergeTargetId) ?? null);
	const selectedReceipt = $derived(data.receipts.find(receipt => receipt.id === selectedReceiptId) ?? null);
	const filteredReceipts = $derived(data.receipts.filter(receipt => {
		const matches = (receipt.storeName ?? '').toLocaleLowerCase().includes(receiptSearch.toLocaleLowerCase());
		const days = receiptRange === 'all' ? 0 : Number(receiptRange);
		return matches && (!days || receipt.purchasedAt >= Date.now() - days * 86400000);
	}));
	const recentProducts = $derived(data.products.filter(product => {
		const days = productRange === 'all' ? 0 : Number(productRange);
		if (!days) return true;
		const cutoff = Date.now() - days * 86400000;
		// Filter by actual purchase observations, not when the catalog entry was created.
		return product.priceHistory.length
			? product.priceHistory.some(price => price.purchasedAt >= cutoff)
			: product.createdAt >= cutoff;
	}).sort((a, b) =>
		(b.latestPrice?.purchasedAt ?? b.createdAt) - (a.latestPrice?.purchasedAt ?? a.createdAt) ||
		a.name.localeCompare(b.name)
	));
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
			return { key, store: latest.storeName!, unit: unitKey(latest.unit), currency: latest.currency, latestPrice: perUnit(latest), date: latest.purchasedAt, observations: prices.length };
		}).sort((a,b) => a.latestPrice-b.latestPrice);
	});
	const bestStorePrice = $derived(storeComparisons.length ? storeComparisons[0] : null);
	const chartPoints = $derived.by(() => {
		if (!chartHistory.length) return '';
		const values = chartHistory.map(perUnit);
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
		return perUnit(history[0]) - perUnit(history[1]);
	};
	const rangeLabel = (range: string) => range === 'all' ? (shoppingHubText('Cała historia', 'Tout')) : range === '7' ? (shoppingHubText('7 dni', '7 jours')) : range === '30' ? (shoppingHubText('30 dni', '30 jours')) : range === '90' ? (shoppingHubText('3 miesiące', '3 mois')) : range === '180' ? (shoppingHubText('6 miesięcy', '6 mois')) : (shoppingHubText('Rok', '1 an'));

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
		} catch { error = shoppingHubText('Nie udało się pobrać danych.', 'Impossible de charger les données.'); }
		finally { loading = false; }
	}
	onMount(loadData);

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
				? (shoppingHubText('Produkt zapisano i dodano nową cenę do historii.', 'Produit enregistré et nouveau prix ajouté à l’historique.'))
				: result.matched ? (shoppingHubText('Rozpoznano istniejący produkt — nie utworzono duplikatu.', 'Produit existant reconnu — aucun doublon créé.')) : (shoppingHubText('Produkt dodany do katalogu.', 'Produit ajouté au catalogue.'));
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

	async function deleteProduct() {
		if (!selectedProduct) return;
		const productName = selectedProduct.name;
		const confirmed = confirm(shoppingHubText(`Usunąć produkt „${productName}” z katalogu? Jego ceny nie będą już w historii produktu, ale pozycje i kwoty na paragonach zostaną zachowane.`, `Supprimer « ${productName} » du catalogue ? Son historique de prix ne sera plus associé au produit, mais les lignes et montants des tickets seront conservés.`, currentLang(), `Delete “${productName}” from the catalog? Its prices will no longer appear in the product history, but receipt items and amounts will be preserved.`, `„${productName}“ aus dem Katalog löschen? Die Preise werden nicht mehr im Produktverlauf angezeigt, aber Belegpositionen und Beträge bleiben erhalten.`));
		if (!confirmed) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: selectedProduct.id }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			selectedProductId = null;
			notice = shoppingHubText('Produkt usunięto. Pozycje na paragonach zostały zachowane.', 'Produit supprimé. Les lignes des tickets ont été conservées.');
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}


	function beginProductEdit() {
		if (!selectedProduct) return;
		productEditName = selectedProduct.name;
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
				body: JSON.stringify({ id: selectedProduct.id, name: productEditName, brand: productEditBrand, unit: productEditUnit, price: productEditPrice, currency: productEditCurrency, storeName: productEditStore, purchasedAt: productEditDate ? new Date(`${productEditDate}T12:00:00`).getTime() : undefined })
			});
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			editingProduct = false;
			notice = result.priceAdded ? (shoppingHubText('Dane produktu zapisano i dodano nową cenę do historii.', 'Produit mis à jour et nouveau prix ajouté à l’historique.')) : (shoppingHubText('Dane produktu zostały zapisane. Historia cen pozostała bez zmian.', 'Produit mis à jour. Historique des prix conservé.'));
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
				notice = shoppingHubText('Rozpoznano produkt. Możesz dopisać aktualną cenę — zostanie dodana jako nowy wpis historii.', 'Produit reconnu. Vous pouvez ajouter le prix actuel comme nouvelle entrée d’historique.');
				return;
			}
			if (selectedProduct) {
				const response = await fetch('/api/shopping-hub/barcodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, barcode: code }) });
				const result = await response.json();
				if (!response.ok) throw apiFailure(result);
				notice = shoppingHubText('Kod EAN przypisano do produktu.', 'Code EAN associé au produit.');
				await loadData();
				return;
			}
			productBarcode = code;
			if (found.name) productName = found.name;
			addProductOpen = true;
			notice = found.name
				? (shoppingHubText('Odczytano kod. Sprawdź nazwę i zapisz produkt.', 'Code lu. Vérifiez le nom et enregistrez le produit.'))
				: (shoppingHubText('Kod odczytany. Uzupełnij nazwę produktu i zapisz.', 'Code lu. Saisissez le nom du produit et enregistrez.'));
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
			notice = shoppingHubText('Kod kreskowy przypisano do produktu.', 'Code-barres associé au produit.');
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
			notice = shoppingHubText('Produkty scalono. Historia cen i kody kreskowe zostały przeniesione.', 'Produits fusionnés. Historique des prix et codes-barres transférés.');
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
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
				if (!priceMatch) return { ...row, item: null, error: shoppingHubText('Brak ceny na końcu wiersza', 'Prix manquant à la fin de la ligne', currentLang(), 'Missing price at the end of the line', 'Preis am Zeilenende fehlt') };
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
			if (!name) return { ...row, item: null, error: shoppingHubText('Brak nazwy produktu', 'Nom de produit manquant', currentLang(), 'Missing product name', 'Produktname fehlt') };
			if (!Number.isFinite(price) || price < 0) return { ...row, item: null, error: shoppingHubText('Nieprawidłowa cena', 'Prix invalide', currentLang(), 'Invalid price', 'Ungültiger Preis') };
			if (!Number.isFinite(quantity) || quantity <= 0) return { ...row, item: null, error: shoppingHubText('Nieprawidłowa ilość', 'Quantité invalide', currentLang(), 'Invalid quantity', 'Ungültige Menge') };
			return { ...row, item: { name, price, quantity, unit: unit || null }, error: null };
		});
	}
	const parsedReceiptLines = $derived(parseReceiptLines(receiptLines));
	const parsedReceiptEditLines = $derived(parseReceiptLines(receiptEditLines));
	const receiptItems = $derived(parsedReceiptLines.flatMap(row => row.item ? [row.item] : []));
	const receiptEditItems = $derived(parsedReceiptEditLines.flatMap(row => row.item ? [row.item] : []));

	function unusualPrice(item: ParsedReceiptItem, currency: ShoppingCurrency) {
		const key = normalizeProductText(item.name);
		const product = key ? data.products.find(candidate => normalizeProductText(candidate.name) === key) : undefined;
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
			error = shoppingHubText('Popraw pozycje oznaczone błędem. Wpisz nazwę produktu, opcjonalnie ilość i jednostkę, a cenę na końcu.', 'Corrigez les lignes en erreur. Saisissez le nom, éventuellement la quantité et l’unité, puis le prix à la fin.');
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeName, purchasedAt: new Date(`${receiptDate}T${receiptTime}`).getTime(), currency: receiptCurrency, items }) });
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			receiptLines = ''; storeName = '';
			notice = shoppingHubText(`Paragon zapisany. Dodano ${result.itemCount} pozycji.`, `Ticket enregistré : ${result.itemCount} articles.`, currentLang(), `Receipt saved. Added ${result.itemCount} items.`, `Beleg gespeichert. ${result.itemCount} Positionen hinzugefügt.`);
			section = 'overview'; selectedReceiptId = result.receiptId;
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
		receiptEditLines = receipt.items.map(item => `${item.productName ?? t.shopping_unknown_product}; ${String(item.price).replace('.', ',')}; ${String(item.quantity).replace('.', ',')}; ${item.unit ?? ''}`).join('\n');
		error = ''; notice = '';
	}

	async function saveReceiptEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!editingReceiptId) return;
		const rows = parsedReceiptEditLines;
		const items = rows.flatMap(row => row.item ? [row.item] : []);
		if (!items.length || rows.some(row => !row.item)) {
			error = shoppingHubText('Popraw pozycje oznaczone błędem. Wpisz nazwę produktu, opcjonalnie ilość i jednostkę, a cenę na końcu.', 'Corrigez les lignes en erreur. Saisissez le nom, éventuellement la quantité et l’unité, puis le prix à la fin.');
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch(`/api/shopping-hub/receipts/${editingReceiptId}`, {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ storeName: receiptEditStoreName, purchasedAt: new Date(`${receiptEditDate}T${receiptEditTime}`).getTime(), currency: receiptEditCurrency, items })
			});
			const result = await response.json();
			if (!response.ok) throw apiFailure(result);
			editingReceiptId = null;
			notice = shoppingHubText('Paragon został poprawiony.', 'Ticket mis à jour.');
			await loadData();
		} catch (e) { error = failureText(e); }
		finally { saving = false; }
	}

</script>

<svelte:head>
	<title>{shoppingHubText('Zakupy i ceny · Groly', 'Achats et prix · Groly')}</title>
	<meta name="description" content={shoppingHubText('Katalog produktów i historia cen zakupów.', 'Catalogue de produits et historique des prix.')} />
</svelte:head>

<div class="min-h-dvh px-4 pt-5 pb-28" style="background: var(--color-bg); color: var(--color-on-surface);">
	<div class="mx-auto w-full max-w-[430px]">
		<header class="mb-6 flex items-center justify-between">
			<div><p class="text-xs font-semibold uppercase tracking-[0.16em]" style="color: var(--color-primary)">Groly</p><h1 class="mt-1 text-2xl font-bold tracking-tight">{shoppingHubText('Zakupy i ceny', 'Achats et prix')}</h1><p class="mt-1 text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Twój katalog produktów i historia cen.', 'Votre catalogue et historique des prix.')}</p></div>
			<div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: color-mix(in srgb, var(--color-primary) 13%, transparent); color: var(--color-primary)">
				<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L22 7H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></svg>
			</div>
		</header>

		{#if selectedProduct}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedProductId = null}>← {shoppingHubText('Wróć do produktów', 'Retour aux produits')}</button>
			<div class="mb-4 flex flex-wrap gap-2">
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={beginProductEdit} disabled={saving}>{shoppingHubText('Edytuj produkt', 'Modifier le produit')}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => { mergeOpen = !mergeOpen; mergeSearch = ''; showAllMergeTargets = false; mergeTargetId = null; }} disabled={saving}>{shoppingHubText('Scal z innym produktem', 'Fusionner avec un produit')}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)" onclick={deleteProduct} disabled={saving}>{saving ? '…' : (shoppingHubText('Usuń produkt', 'Supprimer le produit'))}</button>
			</div>
			{#if editingProduct}
				<form class="mb-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveProductEdit}>
					<h3 class="font-semibold">{shoppingHubText('Edytuj dane produktu', 'Modifier les informations du produit')}</h3>
					<label class="block text-xs font-medium" for="edit-product-name">{shoppingHubText('Nazwa produktu', 'Nom du produit')}</label>
					<input id="edit-product-name" class="hub-input" bind:value={productEditName} maxlength="160" required/>
					<div class="grid grid-cols-2 gap-2">
						<div><label class="mb-1 block text-xs font-medium" for="edit-product-brand">{shoppingHubText('Marka', 'Marque')}</label><input id="edit-product-brand" class="hub-input" bind:value={productEditBrand} maxlength="120"/></div>
						<div><label class="mb-1 block text-xs font-medium" for="edit-product-unit">{shoppingHubText('Jednostka / opakowanie', 'Unité / conditionnement')}</label><input id="edit-product-unit" class="hub-input" bind:value={productEditUnit} maxlength="80"/></div>
					</div>
					<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
						<h4 class="text-sm font-semibold">{shoppingHubText('Dodaj cenę (opcjonalnie)', 'Ajouter un prix (facultatif)')}</h4>
						<div class="grid grid-cols-[1fr_6rem] gap-2"><div><label class="mb-1 block text-xs font-medium" for="edit-product-price">{shoppingHubText('Cena', 'Prix')}</label><input id="edit-product-price" class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={shoppingHubText('Pozostaw puste, jeśli nie znasz ceny', 'Laisser vide si le prix est inconnu')}/></div><div><label class="mb-1 block text-xs font-medium" for="edit-product-currency">{t.shopping_currency_label}</label><select id="edit-product-currency" class="hub-input" aria-label={t.shopping_currency_label} value={productEditCurrency} onchange={(e) => productEditCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div></div>
						<div class="grid grid-cols-2 gap-2">
							<div><label class="mb-1 block text-xs font-medium" for="edit-product-store">{shoppingHubText('Sklep (opcjonalnie)', 'Magasin (facultatif)')}</label><input id="edit-product-store" class="hub-input" bind:value={productEditStore} maxlength="100"/></div>
							<div><label class="mb-1 block text-xs font-medium" for="edit-product-date">{shoppingHubText('Data (opcjonalnie)', 'Date (facultative)')}</label><input id="edit-product-date" class="hub-input" type="date" bind:value={productEditDate}/></div>
						</div>
						<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Podanie ceny doda nowy wpis do historii (ilość: 1). Bez daty zostanie użyta dzisiejsza data. Sklep i data nie są wymagane.', 'Le prix ajouté créera une nouvelle entrée dans l’historique (quantité : 1). La date du jour sera utilisée si elle n’est pas précisée. Magasin et date facultatifs.', currentLang(), 'Adding a price creates a new history entry (quantity: 1). Today’s date is used if no date is provided. Store and date are optional.', 'Mit einem Preis wird ein neuer Verlaufseintrag erstellt (Menge: 1). Ohne Datumsangabe wird das heutige Datum verwendet. Geschäft und Datum sind optional.')}</p>
					</div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Zmiana danych produktu nie modyfikuje wcześniejszych cen, paragonów ani przypisanych kodów kreskowych.', 'La modification des informations ne change pas les anciens prix, tickets ni codes-barres associés.', currentLang(), 'Editing product details does not change previous prices, receipts, or assigned barcodes.', 'Das Ändern der Produktdaten verändert weder frühere Preise und Belege noch zugeordnete Barcodes.')}</p>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingProduct = false}>{shoppingHubText('Anuluj', 'Annuler')}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !productEditName.trim()}>{saving ? '…' : (shoppingHubText('Zapisz zmiany', 'Enregistrer'))}</button></div>
				</form>
			{/if}
			{#if mergeOpen}
				<section class="mb-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="font-semibold">{shoppingHubText('Wybierz produkt docelowy', 'Choisir le produit cible')}</h3>
					<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Trzy najbardziej podobne propozycje. Możesz też wyszukać dowolny produkt.', 'Trois suggestions similaires. Vous pouvez aussi rechercher un produit.', currentLang(), 'The three closest matches. You can also search for any product.', 'Die drei ähnlichsten Vorschläge. Du kannst auch nach jedem Produkt suchen.')}</p>
					<input class="hub-input mt-3" placeholder={shoppingHubText('Szukaj w całym katalogu…', 'Rechercher dans le catalogue…')} bind:value={mergeSearch}/>
					{#each (showAllMergeTargets || mergeSearch ? mergeCandidates : mergeCandidates.slice(0,3)) as candidate}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => mergeTargetId = candidate.product.id} disabled={saving}>
							<span class="min-w-0 flex-1">
								<span class="block truncate text-sm font-semibold">{candidate.product.name}</span>
								<span class="block truncate text-xs" style="color: var(--color-on-surface-variant)">{[candidate.product.brand, candidate.product.unit].filter(Boolean).join(' · ') || (shoppingHubText('Bez marki i jednostki', 'Sans marque ni unité'))}</span>
								<span class="mt-1 block text-xs" style="color: var(--color-on-surface-variant)">{candidate.product.latestPrice?.storeName ?? (shoppingHubText('Cena bez sklepu', 'Prix sans magasin'))} · {candidate.product.latestPrice ? dateTimeText(candidate.product.latestPrice.purchasedAt) : (shoppingHubText('Brak historii cen', 'Aucun historique de prix'))} · {candidate.product.priceHistory.length} {shoppingHubText('cen', 'prix')}</span>
							</span>
							<span class="shrink-0 text-right">
								<span class="block text-lg font-bold tabular-nums">{candidate.product.latestPrice ? money(perUnit(candidate.product.latestPrice), candidate.product.latestPrice.currency) : '—'}</span>
								<span class="block text-[10px]" style="color: var(--color-on-surface-variant)">{shoppingHubText('ostatnia cena', 'dernier prix')}</span>
							</span>
						</button>
					{:else}<p class="py-3 text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Nie znaleziono produktów.', 'Aucun produit trouvé.')}</p>{/each}
					{#if !mergeSearch && !showAllMergeTargets && mergeCandidates.length > 3}<button class="mt-2 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => showAllMergeTargets = true}>{shoppingHubText('Pokaż wszystkie produkty', 'Afficher tous les produits')} ({mergeCandidates.length})</button>{/if}
					{#if mergeTarget && selectedProduct}
						<div class="mt-3 rounded-xl border p-3 space-y-3" style="border-color: var(--color-primary)">
							<div><p class="text-xs font-semibold uppercase tracking-wide" style="color: var(--color-primary)">{shoppingHubText('Podgląd scalania', 'Aperçu de fusion')}</p><p class="mt-1 text-sm">{shoppingHubText('Produkt źródłowy zostanie usunięty, a jego dane trafią do produktu docelowego.', 'Le produit source sera supprimé et ses données transférées vers le produit cible.', currentLang(), 'The source product will be deleted and its data transferred to the target product.', 'Das Quellprodukt wird gelöscht und seine Daten werden auf das Zielprodukt übertragen.')}</p></div>
							<div class="grid grid-cols-2 gap-2">
								<div class="rounded-lg p-2" style="background: var(--color-surface)"><p class="text-xs font-semibold">{shoppingHubText('Źródłowy', 'Source')}</p><p class="text-sm font-bold">{selectedProduct.name}</p><p class="text-xs">{selectedProduct.brand ?? '—'} · {selectedProduct.unit ?? '—'}</p><p class="mt-1 text-xs">{selectedProduct.priceHistory.length} {shoppingHubText('cen', 'prix')} · {(selectedProduct.barcodes ?? []).length} EAN</p></div>
								<div class="rounded-lg p-2" style="background: var(--color-surface)"><p class="text-xs font-semibold">{shoppingHubText('Docelowy', 'Cible')}</p><p class="text-sm font-bold">{mergeTarget.name}</p><p class="text-xs">{mergeTarget.brand ?? '—'} · {mergeTarget.unit ?? '—'}</p><p class="mt-1 text-xs">{mergeTarget.priceHistory.length} {shoppingHubText('cen', 'prix')} · {(mergeTarget.barcodes ?? []).length} EAN</p></div>
							</div>
							<div><p class="text-xs font-semibold mb-1">{shoppingHubText('Historia cen, która zostanie połączona', 'Historique des prix qui sera fusionné')}</p>
								{#each [...selectedProduct.priceHistory.map(price => ({...price, sourceName: selectedProduct.name})), ...mergeTarget.priceHistory.map(price => ({...price, sourceName: mergeTarget.name}))].sort((a,b) => b.purchasedAt-a.purchasedAt) as price}
									<div class="flex justify-between gap-2 border-t py-1.5 text-xs" style="border-color: var(--color-outline-variant)"><span class="min-w-0 truncate">{price.sourceName} · {price.storeName ?? (shoppingHubText('Bez sklepu', 'Sans magasin'))} · {dateText(price.purchasedAt)}</span><strong class="shrink-0">{money(perUnit(price), price.currency)}</strong></div>
								{:else}<p class="text-xs">{shoppingHubText('Brak zapisanych cen.', 'Aucun prix enregistré.')}</p>{/each}
							</div>
							<div><p class="text-xs font-semibold">{shoppingHubText('Kody EAN po scaleniu', 'Codes EAN après fusion')}</p><p class="text-xs break-all">{[...new Set([...(selectedProduct.barcodes ?? []), ...(mergeTarget.barcodes ?? [])])].join(' · ') || '—'}</p></div>
							<p class="text-xs font-semibold">{shoppingHubText('Łącznie:', 'Total :', currentLang(), 'Total:', 'Gesamt:')} {selectedProduct.priceHistory.length + mergeTarget.priceHistory.length} {shoppingHubText('obserwacji cen', 'observations de prix', currentLang(), 'price observations', 'Preisbeobachtungen')}</p>
							<div class="flex gap-2"><button class="flex-1 rounded-xl py-2 text-sm" style="background: var(--color-surface)" onclick={() => mergeTargetId = null}>{shoppingHubText('Wybierz inny', 'Choisir un autre')}</button><button class="flex-1 rounded-xl py-2 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => void mergeProduct()} disabled={saving}>{saving ? '…' : (shoppingHubText('Potwierdź scalenie', 'Confirmer la fusion'))}</button></div>
						</div>
					{/if}
					<button class="mt-3 text-sm" style="color: var(--color-on-surface-variant)" onclick={() => mergeOpen = false}>{shoppingHubText('Anuluj', 'Annuler')}</button>
				</section>
			{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Szczegóły produktu', 'Détail du produit')}</p><h2 class="mt-1 text-xl font-bold">{selectedProduct.name}</h2>
				{#if selectedProduct.brand}<p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedProduct.brand}</p>{/if}
				{#if selectedProduct.barcodes?.length}
					<div class="mt-2"><p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Kody kreskowe przypisane do produktu', 'Codes-barres associés')}</p><div class="mt-1 flex flex-wrap gap-1">{#each selectedProduct.barcodes as code}<span class="rounded-lg px-2 py-1 text-xs" style="background: var(--color-surface)">{code}</span>{/each}</div></div>
				{/if}
				<form class="mt-3 flex gap-2" onsubmit={(event) => { event.preventDefault(); void addProductBarcode(); }}>
					<input class="hub-input min-w-0" placeholder={shoppingHubText('Dodaj kolejny kod kreskowy', 'Ajouter un autre code-barres')} bind:value={newProductBarcode} inputmode="numeric" maxlength="14"/>
					<button class="shrink-0 rounded-xl px-3 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !newProductBarcode.trim()}>{shoppingHubText('Dodaj kod', 'Ajouter')}</button>
				</form>
				<div class="mt-4 flex items-end justify-between"><div><p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Ostatnia cena jednostkowa', 'Dernier prix unitaire')}</p><p class="text-3xl font-bold tabular-nums">{selectedProduct.latestPrice ? money(perUnit(selectedProduct.latestPrice), selectedProduct.latestPrice.currency) : '—'}</p></div>
					{#if priceChange(selectedProduct) !== null}<span class="rounded-full px-3 py-1 text-sm font-semibold" style="background: {priceChange(selectedProduct)! > 0 ? 'color-mix(in srgb, var(--color-error) 12%, transparent)' : priceChange(selectedProduct)! < 0 ? 'color-mix(in srgb, #16a34a 12%, transparent)' : 'var(--color-surface)'}; color: {priceChange(selectedProduct)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(selectedProduct)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(selectedProduct)!), selectedProduct.priceHistory[0].currency)}</span>{/if}
				</div>
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{selectedProduct.latestPrice?.storeName ?? '—'} · {selectedProduct.latestPrice ? dateTimeText(selectedProduct.latestPrice.purchasedAt) : '—'}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="font-semibold">{shoppingHubText('Porównanie cen w sklepach', 'Comparaison des prix par magasin')}</h3>
				{#if bestStorePrice}
					<div class="mt-3 rounded-xl p-3" style="background: color-mix(in srgb, #16a34a 10%, var(--color-surface))">
						<p class="text-xs font-semibold" style="color: #16a34a">{shoppingHubText('Najniższa znana cena', 'Meilleur prix connu')}</p>
						<div class="mt-1 flex items-baseline justify-between gap-2"><strong class="text-2xl tabular-nums">{money(bestStorePrice.latestPrice, bestStorePrice.currency)}</strong><span class="text-sm font-semibold">{bestStorePrice.store}</span></div>
						<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{dateText(bestStorePrice.date)} · {bestStorePrice.observations} {shoppingHubText('zapisanych cen', 'prix enregistrés')} · / {bestStorePrice.unit}</p>
					</div>
					<div class="mt-2 space-y-1">
						{#each storeComparisons as comparison}
							<div class="flex items-center justify-between gap-3 border-t py-2" style="border-color: var(--color-outline-variant)">
								<div class="min-w-0"><p class="truncate text-sm font-medium">{comparison.store}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateText(comparison.date)} · {comparison.observations} {shoppingHubText('cen', 'prix')}</p></div>
								<strong class="shrink-0 tabular-nums">{money(comparison.latestPrice, comparison.currency)} / {comparison.unit}</strong>
							</div>
						{/each}
					</div>
				{:else}
					<p class="mt-2 text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Zapisz ceny z nazwą sklepu i jednostką, aby móc je porównać.', 'Enregistrez des prix avec magasin et unité pour les comparer.')}</p>
				{/if}
				<p class="mt-2 text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Porównanie korzysta wyłącznie z Twoich zapisanych cen. Pokazuje ostatnią cenę z każdego sklepu; porównywane są tylko te same jednostki.', 'Comparaison basée uniquement sur vos prix enregistrés. Dernier prix par magasin ; seules les mêmes unités sont comparées.', currentLang(), 'This comparison uses only your saved prices. It shows the latest price from each store and compares matching units only.', 'Der Vergleich verwendet nur deine gespeicherten Preise. Er zeigt den letzten Preis je Geschäft und vergleicht nur gleiche Einheiten.')}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<div class="flex items-center justify-between gap-2"><h3 class="font-semibold">{shoppingHubText('Historia cen', 'Historique des prix')}</h3><select class="hub-select" bind:value={chartRange}><option value="all">{shoppingHubText('Cała historia', 'Tout')}</option><option value="30">{shoppingHubText('30 dni', '30 jours')}</option><option value="90">3 {shoppingHubText('miesiące', 'mois', currentLang(), 'months', 'Monate')}</option><option value="180">6 {shoppingHubText('miesięcy', 'mois', currentLang(), 'months', 'Monate')}</option><option value="365">{shoppingHubText('Rok', '1 an')}</option></select></div>
				{#if chartHistory.length === 0}<p class="py-8 text-center text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Brak danych w wybranym okresie.', 'Aucune donnée pour cette période.')}</p>
				{:else}
					<div class="mt-4">
						<svg viewBox="0 0 300 112" role="img" aria-label={shoppingHubText('Liniowy wykres historii cen', 'Graphique linéaire de l’historique des prix')} class="w-full overflow-visible">
							<line x1="12" y1="20" x2="288" y2="20" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="56" x2="288" y2="56" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="92" x2="288" y2="92" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/>
							{#if chartHistory.length > 1}<polyline points={chartPoints} fill="none" stroke="var(--color-primary)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>{/if}
							{#each chartHistory as price, i}
								{@const coords = chartPoints.split(' ')[i]?.split(',') ?? ['50','50']}
								<circle cx={coords[0]} cy={coords[1]} r="4" fill="var(--color-primary)" stroke="var(--color-surface-container)" stroke-width="2"><title>{money(perUnit(price), price.currency)} · {price.storeName ?? '—'} · {dateTimeText(price.purchasedAt)}</title></circle>
							{/each}
						</svg>
						<div class="mt-2 flex justify-between text-[10px]" style="color: var(--color-on-surface-variant)"><span>{dateText(chartHistory[0].purchasedAt)}</span><span>{dateText(chartHistory[chartHistory.length - 1].purchasedAt)}</span></div>
						{#if chartHistory.length === 1}<p class="mt-2 text-center text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Dodaj kolejny zakup, aby zobaczyć trend.', 'Ajoutez un autre achat pour voir la tendance.')}</p>{/if}
					</div>
				{/if}
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="mb-2 font-semibold">{shoppingHubText('Poprzednie zakupy', 'Achats précédents')}</h3>
				{#each selectedProduct.priceHistory as price}
					<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div><p class="text-sm font-medium">{price.storeName ?? (shoppingHubText('Sklep nieznany', 'Magasin inconnu'))}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(price.purchasedAt)} · {qty(price.quantity)} {price.unit ?? selectedProduct.unit ?? ''}</p></div><p class="text-sm font-bold tabular-nums">{money(perUnit(price), price.currency)}</p></div>
				{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Brak historii cen.', 'Aucun historique.')}</p>{/each}
			</section>
		{:else if selectedReceipt}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedReceiptId = null}>← {shoppingHubText('Wróć do paragonów', 'Retour aux tickets')}</button>
			{#if error}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(selectedReceipt.purchasedAt)}</p><h2 class="mt-1 text-xl font-bold">{selectedReceipt.storeName ?? (shoppingHubText('Zakupy', 'Achats'))}</h2>
				<div class="mt-3 flex items-center justify-between gap-3"><div><p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedReceipt.itemCount} {shoppingHubText('pozycji', 'articles')}</p><strong>{selectedReceipt.total === null ? '—' : money(selectedReceipt.total, selectedReceipt.currency)}</strong></div>
					<div class="flex shrink-0 gap-2">
						<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => beginReceiptEdit(selectedReceipt)}>{shoppingHubText('Edytuj paragon', 'Modifier le ticket')}</button>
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
					<h3 class="font-semibold">{shoppingHubText('Popraw dane paragonu', 'Modifier le ticket')}</h3>
					<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" aria-label={shoppingHubText('Sklep', 'Magasin')} placeholder={shoppingHubText('Sklep', 'Magasin')} bind:value={receiptEditStoreName}/><select id="edit-receipt-currency" class="hub-input" aria-label={t.shopping_currency_label} bind:value={receiptEditCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="edit-receipt-date">{shoppingHubText('Data zakupów', 'Date des achats')}</label><input id="edit-receipt-date" class="hub-input" type="date" bind:value={receiptEditDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="edit-receipt-time">{shoppingHubText('Godzina', 'Heure')}</label><input id="edit-receipt-time" class="hub-input" type="time" bind:value={receiptEditTime} required/></div></div>
					<label class="block text-xs font-medium" for="edit-receipt-lines">{shoppingHubText('Pozycje — cena na końcu wiersza, bez średników', 'Articles — prix à la fin de chaque ligne, sans séparateurs')}</label>
					<textarea id="edit-receipt-lines" class="hub-input min-h-40 resize-y" bind:value={receiptEditLines} required></textarea>
					{#if receiptEditPriceWarnings.length}
						<div class="rounded-xl p-3 space-y-2" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent); color: var(--color-on-surface)">
							<p class="text-sm font-semibold">{shoppingHubText('Uwaga: nietypowa cena', 'Attention : prix inhabituel')}</p>
							{#each receiptEditPriceWarnings as entry}
								<p class="text-xs">{entry.name}: {money(entry.warning!.currentUnitPrice, entry.warning!.currency)} / {shoppingHubText('poprzednio', 'précédemment')} {money(entry.warning!.previousUnitPrice, entry.warning!.currency)} ({entry.warning!.change > 0 ? '+' : ''}{Math.round(entry.warning!.change * 100)}%). {shoppingHubText('Zapis jest nadal możliwy.', 'Vous pouvez toujours enregistrer.')}</p>
							{/each}
						</div>
					{/if}
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingReceiptId = null}>{shoppingHubText('Anuluj', 'Annuler')}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (shoppingHubText('Zapisz zmiany', 'Enregistrer'))}</button></div>
				</form>
			{:else}
				<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="mb-2 font-semibold">{shoppingHubText('Pozycje paragonu', 'Articles du ticket')}</h3>
					{#each selectedReceipt.items as item}
						<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{item.productName ?? t.shopping_unknown_product}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{qty(item.quantity)} {item.unit ?? ''} × {money(perUnit(item), item.currency)}</p></div><p class="shrink-0 text-sm font-bold">{money(item.price, item.currency)}</p></div>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Brak zapisanych pozycji.', 'Aucun article enregistré.')}</p>{/each}
				</section>
			{/if}
		{:else}
			<nav class="mb-5 grid grid-cols-2 gap-1 rounded-2xl p-1" style="background: var(--color-surface-container)">
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'overview' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'overview'}>{shoppingHubText('Paragony', 'Tickets')}</button>
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'products' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'products'}>{shoppingHubText('Produkty', 'Produits')}</button>
			</nav>
			{#if error}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			{#if section === 'overview'}
				<div class="mb-5 grid grid-cols-3 gap-2">
					{#each [{ label: shoppingHubText('Produkty', 'Produits'), value: data.stats.productCount }, { label: shoppingHubText('Ceny', 'Prix'), value: data.stats.priceCount }, { label: shoppingHubText('Paragony', 'Tickets'), value: data.stats.receiptCount }] as stat}
						<div class="rounded-2xl p-3" style="background: var(--color-surface-container)"><p class="text-[11px]" style="color: var(--color-on-surface-variant)">{stat.label}</p><p class="mt-1 text-2xl font-bold tabular-nums">{stat.value}</p></div>
					{/each}
				</div>
				{#if sharedData.products.length || sharedData.prices.length || sharedData.receipts.length || sharedData.history.length}
					<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
						<h2 class="font-semibold">{shoppingHubText('Udostępnione przez innych użytkowników', 'Partagé par les autres utilisateurs', currentLang(), 'Shared by other users', 'Von anderen Nutzern geteilt')}</h2>
						<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Widoczne są wyłącznie dane, których właściciele zgodzili się udostępnić. Ceny, paragony i historia pozostają oddzielnymi uprawnieniami.', 'Seules les données autorisées par leurs propriétaires sont visibles. Prix, tickets et historique ont des autorisations distinctes.', currentLang(), 'Only data that owners have agreed to share is visible. Prices, receipts, and history have separate sharing permissions.', 'Sichtbar sind nur Daten, deren Eigentümer der Freigabe zugestimmt haben. Preise, Belege und Verlauf haben getrennte Freigabeberechtigungen.')}</p>
						{#if importAvailable > 0}
							<div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl p-3" style="background: color-mix(in srgb, var(--color-primary) 8%, transparent)">
								<p class="text-sm">{shoppingImportAvailable(importAvailable)}</p>
								<button type="button" class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving} onclick={importSharedProducts}>{t.shopping_import_shared_button}</button>
							</div>
						{/if}
						{#if sharedData.products.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{shoppingHubText('Udostępniony katalog', 'Catalogue partagé')} ({sharedData.products.length})</h3>
								{#each sharedData.products as product}
									<div class="border-t py-2" style="border-color: var(--color-outline-variant)"><p class="text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit, product.sourceUsername].filter(Boolean).join(' · ')}</p></div>
								{/each}
							</div>
						{/if}
						{#if sharedData.prices.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{shoppingHubText('Udostępnione ostatnie ceny', 'Derniers prix partagés')} ({sharedData.prices.length})</h3>
								{#each sharedData.prices as price}
									<div class="flex justify-between gap-3 border-t py-2" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{price.productName ?? t.shopping_unknown_product}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{price.sourceUsername ?? ''} · {price.storeName ?? '—'} · {dateText(price.purchasedAt)}</p></div><strong class="shrink-0 text-sm">{money(perUnit(price), price.currency)}</strong></div>
								{/each}
							</div>
						{/if}
						{#if sharedData.receipts.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{shoppingHubText('Udostępnione paragony', 'Tickets partagés')} ({sharedData.receipts.length})</h3>
								{#each sharedData.receipts as receipt}
									<div class="border-t py-2" style="border-color: var(--color-outline-variant)"><div class="flex justify-between gap-2"><p class="text-sm font-medium">{receipt.storeName ?? (shoppingHubText('Zakupy', 'Achats'))} · {receipt.sourceUsername ?? ''}</p><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total, receipt.currency)}</strong></div><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.items.length} {shoppingHubText('pozycji', 'articles')}</p>{#each receipt.items as item}<p class="ml-2 mt-1 text-xs">{item.productName ?? t.shopping_unknown_product} · {money(perUnit(item), receipt.currency)} × {qty(item.quantity)}</p>{/each}</div>
								{/each}
							</div>
						{/if}
						{#if sharedData.history.length}
							<div class="mt-3"><h3 class="text-sm font-semibold">{shoppingHubText('Udostępniona historia zakupów', 'Historique partagé')} ({sharedData.history.length})</h3>
								{#each sharedData.history.slice(0, 20) as entry}
									<div class="flex justify-between gap-2 border-t py-1.5" style="border-color: var(--color-outline-variant)"><span class="min-w-0 truncate text-xs">{entry.productName ?? t.shopping_unknown_product} · {entry.sourceUsername ?? ''} · {dateText(entry.purchasedAt)}</span><strong class="shrink-0 text-xs">{money(perUnit(entry), entry.currency)}</strong></div>
								{/each}
							</div>
						{/if}
					</section>
				{/if}
				<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h2 class="font-semibold">{shoppingHubText('Ostatnie paragony', 'Derniers tickets')}</h2>
					<div class="mt-3 grid grid-cols-2 gap-2"><input class="hub-input" placeholder={shoppingHubText('Szukaj sklepu…', 'Rechercher un magasin…')} bind:value={receiptSearch}/><select class="hub-select" bind:value={receiptRange}><option value="all">{shoppingHubText('Wszystkie daty', 'Toutes les dates')}</option><option value="7">{shoppingHubText('7 dni', '7 jours')}</option><option value="30">30 dni</option><option value="90">3 {shoppingHubText('miesiące', 'mois', currentLang(), 'months', 'Monate')}</option><option value="365">{shoppingHubText('Rok', '1 an')}</option></select></div>
					{#if loading}<p class="py-5 text-center text-sm">{shoppingHubText('Ładowanie…', 'Chargement…', currentLang(), 'Loading…', 'Wird geladen…')}</p>{:else}
						{#each filteredReceipts as receipt}
							<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedReceiptId = receipt.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{receipt.storeName ?? (shoppingHubText('Zakupy', 'Achats'))}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.itemCount} {shoppingHubText('produktów', 'articles')}</p></div><div class="flex shrink-0 items-center gap-2"><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total, receipt.currency)}</strong><span style="color: var(--color-on-surface-variant)">›</span></div></button>
						{:else}<p class="py-5 text-center text-sm" style="color: var(--color-on-surface-variant)">{shoppingHubText('Brak pasujących paragonów.', 'Aucun ticket correspondant.')}</p>{/each}
					{/if}
				</section>

			{:else if section === 'products'}
				{#if addProductOpen}
					<form class="mb-5 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addProduct}>
						<div class="flex items-center justify-between"><h2 class="font-semibold">{shoppingHubText('Dodaj produkt', 'Ajouter un produit')}</h2><button type="button" class="text-sm" style="color: var(--color-primary)" onclick={() => addProductOpen = false}>{shoppingHubText('Anuluj', 'Annuler')}</button></div>
						<input class="hub-input" placeholder={shoppingHubText('Nazwa produktu *', 'Nom du produit *')} bind:value={productName} maxlength="160" required/>
						<div class="grid grid-cols-2 gap-2"><input class="hub-input" placeholder={shoppingHubText('Marka', 'Marque')} bind:value={productBrand}/><input class="hub-input" placeholder={shoppingHubText('Jednostka (np. 1 l)', 'Unité (ex. 1 l)')} bind:value={productUnit}/></div>
						<div class="flex gap-2"><input class="hub-input" placeholder={shoppingHubText('Kod kreskowy (opcjonalnie)', 'Code-barres (facultatif)')} bind:value={productBarcode} inputmode="numeric"/>
							<button type="button" class="shrink-0 rounded-xl px-3 text-xs font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => barcodeScannerOpen = true}>{shoppingHubText('Skanuj EAN', 'Scanner EAN')}</button>
						</div>
						<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
							<h3 class="text-sm font-semibold">{shoppingHubText('Aktualna cena (opcjonalnie)', 'Prix actuel (facultatif)')}</h3>
							<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={t.shopping_price_optional_placeholder}/><select id="new-product-currency" class="hub-input" aria-label={t.shopping_currency_label} value={productEditCurrency} onchange={(e) => productEditCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
							<div class="grid grid-cols-2 gap-2"><input class="hub-input" bind:value={productEditStore} placeholder={shoppingHubText('Sklep (opcjonalnie)', 'Magasin (facultatif)')}/><input class="hub-input" type="date" bind:value={productEditDate} aria-label={shoppingHubText('Data ceny', 'Date du prix')}/></div>
							<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Podanie ceny zapisze nową obserwację w historii. Bez ceny produkt zostanie tylko dodany do katalogu.', 'Un prix renseigné ajoute une nouvelle observation. Sans prix, seul le produit sera ajouté au catalogue.', currentLang(), 'Adding a price saves a new price observation. Without a price, only the product is added to the catalog.', 'Mit Preis wird eine neue Preisbeobachtung gespeichert. Ohne Preis wird nur das Produkt zum Katalog hinzugefügt.')}</p>
						</div>
						<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (shoppingHubText('Dodaj do katalogu', 'Ajouter au catalogue'))}</button>
					</form>
				{/if}
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
					<div class="mb-2 flex items-center justify-between gap-2"><h2 class="font-semibold">{shoppingHubText('Katalog produktów', 'Catalogue de produits')} ({data.products.length})</h2><select aria-label={shoppingHubText('Zakres dat dodania produktów', 'Période des produits')} class="hub-select max-w-[145px]" bind:value={productRange}><option value="all">{shoppingHubText('Wszystkie', 'Tout')}</option><option value="7">7 dni</option><option value="30">30 dni</option><option value="90">3 {shoppingHubText('miesiące', 'mois', currentLang(), 'months', 'Monate')}</option><option value="180">6 {shoppingHubText('miesięcy', 'mois', currentLang(), 'months', 'Monate')}</option><option value="365">{shoppingHubText('Rok', '1 an')}</option></select></div>
					<div class="hub-product-list" aria-label={shoppingHubText('Lista produktów w katalogu', 'Liste des produits du catalogue')}>
						{#each recentProducts as product (product.id)}
							<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedProductId = product.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit].filter(Boolean).join(' · ')}</p></div><div class="shrink-0 text-right"><p class="text-sm font-semibold">{product.latestPrice ? money(perUnit(product.latestPrice), product.latestPrice.currency) : '—'}</p>{#if priceChange(product) !== null}<p class="text-xs font-semibold" style="color: {priceChange(product)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(product)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(product)!), product.priceHistory[0].currency)}</p>{/if}</div></button>
						{:else}<p class="py-4 text-sm">{shoppingHubText('Brak produktów w wybranym okresie.', 'Aucun produit sur cette période.')}</p>{/each}
					</div>
				</section>
			{:else}
				<form class="space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addReceipt}>
					<div class="flex items-center justify-between gap-2"><h2 class="font-semibold">{shoppingHubText('Dodaj paragon', 'Ajouter un ticket')}</h2><button type="button" class="text-sm font-medium" style="color: var(--color-primary)" onclick={() => section = 'overview'}>← {shoppingHubText('Paragony', 'Tickets')}</button></div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{shoppingHubText('Wersja prototypowa: wprowadź pozycje ręcznie. Skanowanie dodamy później.', 'Prototype : saisissez les articles manuellement. La numérisation viendra plus tard.', currentLang(), 'Prototype version: enter items manually. Receipt scanning will be added later.', 'Prototypversion: Positionen manuell eingeben. Das Scannen von Belegen folgt später.')}</p>
					<div class="grid grid-cols-[1fr_6rem] gap-2"><input class="hub-input" placeholder={shoppingHubText('Sklep (np. E.Leclerc)', 'Magasin (ex. E.Leclerc)')} bind:value={storeName}/><select id="receipt-currency" class="hub-input" aria-label={t.shopping_currency_label} value={receiptCurrency} onchange={(e) => receiptCurrencyChoice = e.currentTarget.value as ShoppingCurrency}>{#each SHOPPING_CURRENCIES as code}<option value={code}>{code}</option>{/each}</select></div>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="receipt-date">{shoppingHubText('Data zakupów', 'Date des achats')}</label><input id="receipt-date" class="hub-input" type="date" bind:value={receiptDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="receipt-time">{shoppingHubText('Godzina zakupu', 'Heure des achats')}</label><input id="receipt-time" class="hub-input" type="time" bind:value={receiptTime} required/></div></div>
					<label class="block text-xs font-medium" for="receipt-lines">{shoppingHubText('Pozycje paragonu', 'Articles du ticket')}</label><textarea id="receipt-lines" class="hub-input min-h-36 resize-y" bind:value={receiptLines} placeholder={shoppingHubText('Mleko półtłuste 1 l 1,15&#10;Masło 250 g 2,15&#10;Chleb 3,20', 'Lait demi-écrémé 1 l 1,15&#10;Beurre 250 g 2,15&#10;Pain 3,20', currentLang(), 'Semi-skimmed milk 1 l 1.15&#10;Butter 250 g 2.15&#10;Bread 3.20', 'H-Milch 1 l 1,15&#10;Butter 250 g 2,15&#10;Brot 3,20')} required></textarea>
					{#if receiptPriceWarnings.length}
						<div class="rounded-xl p-3 space-y-2" role="status" style="background: color-mix(in srgb, #d97706 12%, transparent); color: var(--color-on-surface)">
							<p class="text-sm font-semibold">{shoppingHubText('Uwaga: nietypowa cena', 'Attention : prix inhabituel')}</p>
							{#each receiptPriceWarnings as entry}
								<p class="text-xs">{entry.name}: {money(entry.warning!.currentUnitPrice, entry.warning!.currency)} / {shoppingHubText('poprzednio', 'précédemment')} {money(entry.warning!.previousUnitPrice, entry.warning!.currency)} ({entry.warning!.change > 0 ? '+' : ''}{Math.round(entry.warning!.change * 100)}%). {shoppingHubText('Zapis jest nadal możliwy.', 'Vous pouvez toujours enregistrer.')}</p>
							{/each}
						</div>
					{/if}
					<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{shoppingHubText('Format: nazwa produktu, opcjonalnie ilość i jednostka, cena na końcu. Np. Mleko 1 l 1,15. Bez średników.', 'Format : nom du produit, quantité et unité facultatives, prix à la fin. Ex. Lait 1 l 1,15. Sans séparateurs.', currentLang(), 'Format: product name, optional quantity and unit, price at the end. Example: Milk 1 l 1.15. No semicolons.', 'Format: Produktname, optionale Menge und Einheit, Preis am Ende. Beispiel: Milch 1 l 1,15. Keine Semikolons.')}</p>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (shoppingHubText('Zapisz paragon i ceny', 'Enregistrer le ticket'))}</button>
				</form>
			{/if}
		{/if}
	</div>
</div>
{#if barcodeScannerOpen}<BarcodeScanner rawMode onFound={handleShoppingBarcode} onClose={() => barcodeScannerOpen = false}/>{/if}

<AppBottomNav activeTab="shopping" showFab={section !== 'receipt'} fabLabel={section === 'overview' ? (shoppingHubText('Dodaj paragon', 'Ajouter un ticket')) : (shoppingHubText('Dodaj produkt', 'Ajouter un produit'))} onFabTap={() => { if (section === 'overview') { section = 'receipt'; selectedReceiptId = null; } else if (section === 'products') { addProductOpen = true; } }}/>
<style>
	.hub-product-list{max-height:62vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-gutter:stable}.hub-input,.hub-select{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.hub-input:focus,.hub-select:focus{outline:2px solid var(--color-primary);outline-offset:1px}
</style>

