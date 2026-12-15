<script lang="ts">
	import { onMount } from 'svelte';
	import { currentLang } from '#lib/i18n.svelte';
	import AppBottomNav from '#lib/components/AppBottomNav.svelte';

	type Price = { id: string; productId: string; receiptId: string | null; price: number; quantity: number; unit: string | null; storeName: string | null; purchasedAt: number; createdAt: number; currency: string };
	type Product = { id: string; name: string; brand: string | null; barcode: string | null; barcodes?: string[]; unit: string | null; createdAt: number; latestPrice: Price | null; priceHistory: Price[] };
	type ReceiptItem = Price & { productName: string };
	type Receipt = { id: string; storeName: string | null; purchasedAt: number; total: number | null; currency: string; source: string; itemCount: number; items: ReceiptItem[] };
	type HubData = { products: Product[]; receipts: Receipt[]; stats: { productCount: number; priceCount: number; receiptCount: number } };

	let data = $state<HubData>({ products: [], receipts: [], stats: { productCount: 0, priceCount: 0, receiptCount: 0 } });
	let loading = $state(true);
	let saving = $state(false);
	let error = $state('');
	let notice = $state('');
	let section = $state<'overview' | 'products' | 'receipt'>('overview');
	let selectedProductId = $state<string | null>(null);
	let mergeOpen = $state(false);
	let mergeSearch = $state('');
	let showAllMergeTargets = $state(false);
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
	const now = new Date();
	const localDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
	const localTime = (date: Date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
	let receiptDate = $state(localDate(now));
	let receiptTime = $state(localTime(now));
	let receiptLines = $state('');
	const isPolish = $derived(currentLang() === 'pl');
	const money = (value: number) => new Intl.NumberFormat(isPolish ? 'pl-PL' : 'fr-FR', { style: 'currency', currency: 'EUR' }).format(value);
	const dateText = (value: number) => new Intl.DateTimeFormat(isPolish ? 'pl-PL' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));
	const dateTimeText = (value: number) => `${dateText(value)} · ${new Intl.DateTimeFormat(isPolish ? 'pl-PL' : 'fr-FR', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))}`;
	const dateInput = (value: number) => new Date(value).toISOString().slice(0, 10);
	const selectedProduct = $derived(data.products.find(product => product.id === selectedProductId) ?? null);
	const mergeCandidates = $derived.by(() => {
		if (!selectedProduct) return [];
		const source = selectedProduct.name.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
		return data.products.filter(product => product.id !== selectedProduct.id)
			.map(product => ({ product, score: source.filter(token => product.name.toLocaleLowerCase().includes(token)).length / Math.max(source.length, 1) }))
			.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
			.filter(item => !mergeSearch || item.product.name.toLocaleLowerCase().includes(mergeSearch.toLocaleLowerCase()) || (item.product.brand ?? '').toLocaleLowerCase().includes(mergeSearch.toLocaleLowerCase()));
	});
	const selectedReceipt = $derived(data.receipts.find(receipt => receipt.id === selectedReceiptId) ?? null);
	const filteredReceipts = $derived(data.receipts.filter(receipt => {
		const matches = (receipt.storeName ?? '').toLocaleLowerCase().includes(receiptSearch.toLocaleLowerCase());
		const days = receiptRange === 'all' ? 0 : Number(receiptRange);
		return matches && (!days || receipt.purchasedAt >= Date.now() - days * 86400000);
	}));
	const recentProducts = $derived(data.products.filter(product => {
		const days = productRange === 'all' ? 0 : Number(productRange);
		return !days || product.createdAt >= Date.now() - days * 86400000;
	}).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8));
	const chartHistory = $derived((selectedProduct?.priceHistory ?? []).filter(price => chartRange === 'all' || price.purchasedAt >= Date.now() - Number(chartRange) * 86400000).slice().sort((a, b) => a.purchasedAt - b.purchasedAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id)));
	const chartPoints = $derived.by(() => {
		if (!chartHistory.length) return '';
		const values = chartHistory.map(price => price.price / Math.max(price.quantity, 1));
		const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
		return values.map((value, index) => {
			const x = chartHistory.length === 1 ? 50 : 12 + index * 276 / (chartHistory.length - 1);
			const y = 92 - ((value - min) / span) * 72;
			return x + ',' + y;
		}).join(' ');
	});
	const priceChange = (product: Product) => {
		const history = product.priceHistory;
		if (history.length < 2) return null;
		return (history[0].price / history[0].quantity) - (history[1].price / history[1].quantity);
	};
	const rangeLabel = (range: string) => range === 'all' ? (isPolish ? 'Cała historia' : 'Tout') : range === '7' ? (isPolish ? '7 dni' : '7 jours') : range === '30' ? (isPolish ? '30 dni' : '30 jours') : range === '90' ? (isPolish ? '3 miesiące' : '3 mois') : range === '180' ? (isPolish ? '6 miesięcy' : '6 mois') : (isPolish ? 'Rok' : '1 an');

	async function loadData() {
		loading = true;
		try {
			const response = await fetch('/api/shopping-hub');
			if (!response.ok) throw new Error();
			data = await response.json();
		} catch { error = isPolish ? 'Nie udało się pobrać danych.' : 'Impossible de charger les données.'; }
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
			if (!response.ok) throw new Error(result.error ?? 'Save failed');
			productName = ''; productBrand = ''; productBarcode = ''; productUnit = '';
			notice = result.matched ? (isPolish ? 'Rozpoznano istniejący produkt — nie utworzono duplikatu.' : 'Produit existant reconnu — aucun doublon créé.') : (isPolish ? 'Produkt dodany do katalogu.' : 'Produit ajouté au catalogue.');
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Save failed'; }
		finally { saving = false; }
	}

	async function deleteProduct() {
		if (!selectedProduct) return;
		const productName = selectedProduct.name;
		const confirmed = confirm(isPolish
			? `Usunąć produkt „${productName}” z katalogu? Jego ceny nie będą już w historii produktu, ale pozycje i kwoty na paragonach zostaną zachowane.`
			: `Supprimer « ${productName} » du catalogue ? Son historique de prix ne sera plus associé au produit, mais les lignes et montants des tickets seront conservés.`);
		if (!confirmed) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: selectedProduct.id }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Delete failed');
			selectedProductId = null;
			notice = isPolish ? 'Produkt usunięto. Pozycje na paragonach zostały zachowane.' : 'Produit supprimé. Les lignes des tickets ont été conservées.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Delete failed'; }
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
				body: JSON.stringify({ id: selectedProduct.id, name: productEditName, brand: productEditBrand, unit: productEditUnit, price: productEditPrice, storeName: productEditStore, purchasedAt: productEditDate ? new Date(`${productEditDate}T12:00:00`).getTime() : undefined })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Update failed');
			editingProduct = false;
			notice = result.priceAdded ? (isPolish ? 'Dane produktu zapisano i dodano nową cenę do historii.' : 'Produit mis à jour et nouveau prix ajouté à l’historique.') : (isPolish ? 'Dane produktu zostały zapisane. Historia cen pozostała bez zmian.' : 'Produit mis à jour. Historique des prix conservé.');
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Update failed'; }
		finally { saving = false; }
	}

	async function addProductBarcode() {
		if (!selectedProduct || !newProductBarcode.trim()) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/barcodes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: selectedProduct.id, barcode: newProductBarcode.trim() }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Barcode assignment failed');
			newProductBarcode = '';
			notice = isPolish ? 'Kod kreskowy przypisano do produktu.' : 'Code-barres associé au produit.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Barcode assignment failed'; }
		finally { saving = false; }
	}

	async function mergeProduct(targetId: string) {
		if (!selectedProduct) return;
		const target = data.products.find(product => product.id === targetId);
		if (!target) return;
		if (!confirm(isPolish ? `Scalić „${selectedProduct.name}” z „${target.name}”? Historia cen i kody kreskowe zostaną przeniesione do produktu docelowego.` : `Fusionner « ${selectedProduct.name} » avec « ${target.name} » ? Les prix et codes-barres seront transférés.`)) return;
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceId: selectedProduct.id, targetId }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Merge failed');
			selectedProductId = targetId; mergeOpen = false; mergeSearch = ''; showAllMergeTargets = false;
			notice = isPolish ? 'Produkty scalono. Historia cen i kody kreskowe zostały przeniesione.' : 'Produits fusionnés. Historique des prix et codes-barres transférés.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Merge failed'; }
		finally { saving = false; }
	}



	type ParsedReceiptItem = { name: string; price: number; quantity: number; unit: string | null };
	type ParsedReceiptRow = { line: number; raw: string; item: ParsedReceiptItem | null; error: string | null };
	function parseReceiptLines(value: string): ParsedReceiptRow[] {
		const unitPattern = '(kg|g|gram(?:ów|y)?|l|lit(?:r|ra|ry|rów)?|ml|cl|szt(?:\\.)?|pcs?|opak(?:owanie|owania|owań)?|pack)';
		return value.split('\\n').map((raw, index) => ({ raw: raw.trim(), line: index + 1 })).filter(row => row.raw).map(row => {
			let name = '', rawPrice = '', rawQuantity = '', unit: string | null = null;
			if (/[;|\\t]/.test(row.raw)) {
				const parts = row.raw.split(/[;|\\t]/).map(part => part.trim());
				name = parts[0] ?? ''; rawPrice = parts[1] ?? ''; rawQuantity = parts[2] ?? ''; unit = parts[3] || null;
			} else {
				const priceMatch = row.raw.match(/(?:^|\\s)(\\d+(?:[.,]\\d{1,2})?)\\s*€?$/);
				if (!priceMatch) return { ...row, item: null, error: 'Brak ceny na końcu wiersza' };
				rawPrice = priceMatch[1];
				name = row.raw.slice(0, priceMatch.index).trim();
				const quantityMatch = name.match(new RegExp('^(.*?)\\\\s+(\\\\d+(?:[.,]\\\\d+)?)\\\\s*' + unitPattern + '
		event.preventDefault();
		const items = receiptItems;
		if (!items.length || parsedReceiptLines.some(row => row.error)) {
			const invalid = parsedReceiptLines.find(row => row.error);
			error = isPolish ? (invalid ? `Wiersz ${invalid.line}: ${invalid.error}. Popraw go przed zapisaniem.` : 'Dodaj co najmniej jedną prawidłową pozycję.') : (invalid ? `Ligne ${invalid.line} : ${invalid.error}. Corrigez-la avant l’enregistrement.` : 'Ajoutez au moins un article valide.');
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeName, purchasedAt: new Date(`${receiptDate}T${receiptTime}`).getTime(), items }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Import failed');
			receiptLines = ''; storeName = '';
			notice = isPolish ? `Paragon zapisany. Dodano ${result.itemCount} pozycji.` : `Ticket enregistré : ${result.itemCount} articles.`;
			section = 'overview'; selectedReceiptId = result.receiptId;
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Import failed'; }
		finally { saving = false; }
	}

	async function beginReceiptEdit(receipt: Receipt) {
		editingReceiptId = receipt.id;
		receiptEditStoreName = receipt.storeName ?? '';
		const purchased = new Date(receipt.purchasedAt);
		receiptEditDate = localDate(purchased);
		receiptEditTime = localTime(purchased);
		receiptEditLines = receipt.items.map(item => `${item.productName}; ${String(item.price).replace('.', ',')}; ${String(item.quantity).replace('.', ',')}; ${item.unit ?? ''}`).join('\n');
		error = ''; notice = '';
	}

	async function saveReceiptEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!editingReceiptId) return;
		const items = receiptEditItems;
		if (!items.length || parsedReceiptEditLines.some(row => row.error)) {
			const invalid = parsedReceiptEditLines.find(row => row.error);
			error = isPolish ? (invalid ? `Wiersz ${invalid.line}: ${invalid.error}. Popraw go przed zapisaniem.` : 'Dodaj co najmniej jedną prawidłową pozycję.') : (invalid ? `Ligne ${invalid.line} : ${invalid.error}. Corrigez-la avant l’enregistrement.` : 'Ajoutez au moins un article valide.');
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch(`/api/shopping-hub/receipts/${editingReceiptId}`, {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ storeName: receiptEditStoreName, purchasedAt: new Date(`${receiptEditDate}T${receiptEditTime}`).getTime(), items })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Update failed');
			editingReceiptId = null;
			notice = isPolish ? 'Paragon został poprawiony.' : 'Ticket mis à jour.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Update failed'; }
		finally { saving = false; }
	}

</script>

<svelte:head>
	<title>{isPolish ? 'Zakupy i ceny · Groly' : 'Achats et prix · Groly'}</title>
	<meta name="description" content={isPolish ? 'Katalog produktów i historia cen zakupów.' : 'Catalogue de produits et historique des prix.'} />
</svelte:head>

<div class="min-h-dvh px-4 pt-5 pb-28" style="background: var(--color-bg); color: var(--color-on-surface);">
	<div class="mx-auto w-full max-w-[430px]">
		<header class="mb-6 flex items-center justify-between">
			<div><p class="text-xs font-semibold uppercase tracking-[0.16em]" style="color: var(--color-primary)">Groly</p><h1 class="mt-1 text-2xl font-bold tracking-tight">{isPolish ? 'Zakupy i ceny' : 'Achats et prix'}</h1><p class="mt-1 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Twój katalog produktów i historia cen.' : 'Votre catalogue et historique des prix.'}</p></div>
			<div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: color-mix(in srgb, var(--color-primary) 13%, transparent); color: var(--color-primary)">
				<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L22 7H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></svg>
			</div>
		</header>

		{#if selectedProduct}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedProductId = null}>← {isPolish ? 'Wróć do produktów' : 'Retour aux produits'}</button>
			<div class="mb-4 flex flex-wrap gap-2">
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={beginProductEdit} disabled={saving}>{isPolish ? 'Edytuj produkt' : 'Modifier le produit'}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => { mergeOpen = !mergeOpen; mergeSearch = ''; showAllMergeTargets = false; }} disabled={saving}>{isPolish ? 'Scal z innym produktem' : 'Fusionner avec un produit'}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)" onclick={deleteProduct} disabled={saving}>{saving ? '…' : (isPolish ? 'Usuń produkt' : 'Supprimer le produit')}</button>
			</div>
			{#if editingProduct}
				<form class="mb-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveProductEdit}>
					<h3 class="font-semibold">{isPolish ? 'Edytuj dane produktu' : 'Modifier les informations du produit'}</h3>
					<label class="block text-xs font-medium">{isPolish ? 'Nazwa produktu' : 'Nom du produit'}</label>
					<input class="hub-input" bind:value={productEditName} maxlength="160" required/>
					<div class="grid grid-cols-2 gap-2">
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Marka' : 'Marque'}</label><input class="hub-input" bind:value={productEditBrand} maxlength="120"/></div>
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Jednostka / opakowanie' : 'Unité / conditionnement'}</label><input class="hub-input" bind:value={productEditUnit} maxlength="80"/></div>
					</div>
					<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
						<h4 class="text-sm font-semibold">{isPolish ? 'Dodaj cenę (opcjonalnie)' : 'Ajouter un prix (facultatif)'}</h4>
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Cena' : 'Prix'} (€)</label><input class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={isPolish ? 'Pozostaw puste, jeśli nie znasz ceny' : 'Laisser vide si le prix est inconnu'}/></div>
						<div class="grid grid-cols-2 gap-2">
							<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Sklep (opcjonalnie)' : 'Magasin (facultatif)'}</label><input class="hub-input" bind:value={productEditStore} maxlength="100"/></div>
							<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Data (opcjonalnie)' : 'Date (facultative)'}</label><input class="hub-input" type="date" bind:value={productEditDate}/></div>
						</div>
						<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Podanie ceny doda nowy wpis do historii (ilość: 1). Bez daty zostanie użyta dzisiejsza data. Sklep i data nie są wymagane.' : 'Le prix ajouté créera une nouvelle entrée dans l’historique (quantité : 1). La date du jour sera utilisée si elle n’est pas précisée. Magasin et date facultatifs.'}</p>
					</div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Zmiana danych produktu nie modyfikuje wcześniejszych cen, paragonów ani przypisanych kodów kreskowych.' : 'La modification des informations ne change pas les anciens prix, tickets ni codes-barres associés.'}</p>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingProduct = false}>{isPolish ? 'Anuluj' : 'Annuler'}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !productEditName.trim()}>{saving ? '…' : (isPolish ? 'Zapisz zmiany' : 'Enregistrer')}</button></div>
				</form>
			{/if}
			{#if mergeOpen}
				<section class="mb-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="font-semibold">{isPolish ? 'Wybierz produkt docelowy' : 'Choisir le produit cible'}</h3>
					<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Trzy najbardziej podobne propozycje. Możesz też wyszukać dowolny produkt.' : 'Trois suggestions similaires. Vous pouvez aussi rechercher un produit.'}</p>
					<input class="hub-input mt-3" placeholder={isPolish ? 'Szukaj w całym katalogu…' : 'Rechercher dans le catalogue…'} bind:value={mergeSearch}/>
					{#each (showAllMergeTargets || mergeSearch ? mergeCandidates : mergeCandidates.slice(0,3)) as candidate}
						<button class="flex w-full items-center justify-between gap-2 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => mergeProduct(candidate.product.id)} disabled={saving}>
							<span class="min-w-0"><span class="block truncate text-sm font-semibold">{candidate.product.name}</span><span class="block text-xs" style="color: var(--color-on-surface-variant)">{[candidate.product.brand, candidate.product.unit].filter(Boolean).join(' · ')} · {candidate.product.priceHistory.length} {isPolish ? 'cen' : 'prix'}</span></span><span>›</span>
						</button>
					{:else}<p class="py-3 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Nie znaleziono produktów.' : 'Aucun produit trouvé.'}</p>{/each}
					{#if !mergeSearch && !showAllMergeTargets && mergeCandidates.length > 3}<button class="mt-2 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => showAllMergeTargets = true}>{isPolish ? 'Pokaż wszystkie produkty' : 'Afficher tous les produits'} ({mergeCandidates.length})</button>{/if}
					<button class="mt-3 text-sm" style="color: var(--color-on-surface-variant)" onclick={() => mergeOpen = false}>{isPolish ? 'Anuluj' : 'Annuler'}</button>
				</section>
			{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Szczegóły produktu' : 'Détail du produit'}</p><h2 class="mt-1 text-xl font-bold">{selectedProduct.name}</h2>
				{#if selectedProduct.brand}<p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedProduct.brand}</p>{/if}
				{#if selectedProduct.barcodes?.length}
					<div class="mt-2"><p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Kody kreskowe przypisane do produktu' : 'Codes-barres associés'}</p><div class="mt-1 flex flex-wrap gap-1">{#each selectedProduct.barcodes as code}<span class="rounded-lg px-2 py-1 text-xs" style="background: var(--color-surface)">{code}</span>{/each}</div></div>
				{/if}
				<form class="mt-3 flex gap-2" onsubmit={(event) => { event.preventDefault(); void addProductBarcode(); }}>
					<input class="hub-input min-w-0" placeholder={isPolish ? 'Dodaj kolejny kod kreskowy' : 'Ajouter un autre code-barres'} bind:value={newProductBarcode} inputmode="numeric" maxlength="14"/>
					<button class="shrink-0 rounded-xl px-3 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !newProductBarcode.trim()}>{isPolish ? 'Dodaj kod' : 'Ajouter'}</button>
				</form>
				<div class="mt-4 flex items-end justify-between"><div><p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Ostatnia cena jednostkowa' : 'Dernier prix unitaire'}</p><p class="text-3xl font-bold tabular-nums">{selectedProduct.latestPrice ? money(selectedProduct.latestPrice.price / selectedProduct.latestPrice.quantity) : '—'}</p></div>
					{#if priceChange(selectedProduct) !== null}<span class="rounded-full px-3 py-1 text-sm font-semibold" style="background: {priceChange(selectedProduct)! > 0 ? 'color-mix(in srgb, var(--color-error) 12%, transparent)' : priceChange(selectedProduct)! < 0 ? 'color-mix(in srgb, #16a34a 12%, transparent)' : 'var(--color-surface)'}; color: {priceChange(selectedProduct)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(selectedProduct)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(selectedProduct)!))}</span>{/if}
				</div>
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{selectedProduct.latestPrice?.storeName ?? '—'} · {selectedProduct.latestPrice ? dateTimeText(selectedProduct.latestPrice.purchasedAt) : '—'}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<div class="flex items-center justify-between gap-2"><h3 class="font-semibold">{isPolish ? 'Historia cen' : 'Historique des prix'}</h3><select class="hub-select" bind:value={chartRange}><option value="all">{isPolish ? 'Cała historia' : 'Tout'}</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="180">6 {isPolish ? 'miesięcy' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
				{#if chartHistory.length === 0}<p class="py-8 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak danych w wybranym okresie.' : 'Aucune donnée pour cette période.'}</p>
				{:else}
					<div class="mt-4">
						<svg viewBox="0 0 300 112" role="img" aria-label={isPolish ? 'Liniowy wykres historii cen' : 'Graphique linéaire de l’historique des prix'} class="w-full overflow-visible">
							<line x1="12" y1="20" x2="288" y2="20" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="56" x2="288" y2="56" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="92" x2="288" y2="92" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/>
							{#if chartHistory.length > 1}<polyline points={chartPoints} fill="none" stroke="var(--color-primary)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>{/if}
							{#each chartHistory as price, i}
								{@const coords = chartPoints.split(' ')[i]?.split(',') ?? ['50','50']}
								<circle cx={coords[0]} cy={coords[1]} r="4" fill="var(--color-primary)" stroke="var(--color-surface-container)" stroke-width="2"><title>{money(price.price / price.quantity)} · {price.storeName ?? '—'} · {dateTimeText(price.purchasedAt)}</title></circle>
							{/each}
						</svg>
						<div class="mt-2 flex justify-between text-[10px]" style="color: var(--color-on-surface-variant)"><span>{dateText(chartHistory[0].purchasedAt)}</span><span>{dateText(chartHistory[chartHistory.length - 1].purchasedAt)}</span></div>
						{#if chartHistory.length === 1}<p class="mt-2 text-center text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Dodaj kolejny zakup, aby zobaczyć trend.' : 'Ajoutez un autre achat pour voir la tendance.'}</p>{/if}
					</div>
				{/if}
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="mb-2 font-semibold">{isPolish ? 'Poprzednie zakupy' : 'Achats précédents'}</h3>
				{#each selectedProduct.priceHistory as price}
					<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div><p class="text-sm font-medium">{price.storeName ?? (isPolish ? 'Sklep nieznany' : 'Magasin inconnu')}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(price.purchasedAt)} · {price.quantity} {price.unit ?? selectedProduct.unit ?? ''}</p></div><p class="text-sm font-bold tabular-nums">{money(price.price / price.quantity)}</p></div>
				{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak historii cen.' : 'Aucun historique.'}</p>{/each}
			</section>
		{:else if selectedReceipt}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedReceiptId = null}>← {isPolish ? 'Wróć do paragonów' : 'Retour aux tickets'}</button>
			{#if error}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(selectedReceipt.purchasedAt)}</p><h2 class="mt-1 text-xl font-bold">{selectedReceipt.storeName ?? (isPolish ? 'Zakupy' : 'Achats')}</h2>
				<div class="mt-3 flex items-center justify-between gap-3"><div><p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedReceipt.itemCount} {isPolish ? 'pozycji' : 'articles'}</p><strong>{selectedReceipt.total === null ? '—' : money(selectedReceipt.total)}</strong></div>
					<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => beginReceiptEdit(selectedReceipt)}>{isPolish ? 'Edytuj paragon' : 'Modifier le ticket'}</button>
				</div>
			</section>
			{#if editingReceiptId === selectedReceipt.id}
				<form class="mt-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveReceiptEdit}>
					<h3 class="font-semibold">{isPolish ? 'Popraw dane paragonu' : 'Modifier le ticket'}</h3>
					<input class="hub-input" placeholder={isPolish ? 'Sklep' : 'Magasin'} bind:value={receiptEditStoreName}/>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Data zakupów' : 'Date des achats'}</label><input class="hub-input" type="date" bind:value={receiptEditDate} required/></div><div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Godzina' : 'Heure'}</label><input class="hub-input" type="time" bind:value={receiptEditTime} required/></div></div>
					<div class="space-y-2">
						<label class="block text-xs font-semibold">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</label>
						<div class="rounded-xl p-3 text-xs leading-relaxed" style="background: var(--color-surface); color: var(--color-on-surface-variant)">
							<strong class="block mb-1" style="color: var(--color-on-surface)">{isPolish ? 'Cena zawsze na końcu wiersza. Ilość i jednostka są opcjonalne.' : 'Le prix toujours à la fin. Quantité et unité sont facultatives.'}</strong>
							{isPolish ? 'Np. Mleko 1 l 1,29 · Masło 200 g 2,79 · Chleb 3,20. Nadal obsługiwany jest też format ze średnikami.' : 'Ex. Lait 1 l 1,29 · Beurre 200 g 2,79 · Pain 3,20. Le format avec points-virgules reste accepté.'}
						</div>
						<textarea class="hub-input min-h-40 resize-y" bind:value={receiptEditLines}></textarea>
						<div class="space-y-1 text-[11px]" style="color: var(--color-on-surface-variant)">
							<p>{isPolish ? `Rozpoznano: ${receiptEditItems.length} z ${parsedReceiptEditLines.length} pozycji.` : `Reconnu : ${receiptEditItems.length} sur ${parsedReceiptEditLines.length} articles.`}</p>
							{#each parsedReceiptEditLines as row}<p class={row.error ? 'text-red-500' : 'text-green-600'}>{row.error ? `⚠ Wiersz ${row.line}: ${row.error}` : `✓ ${row.item!.name} · ${row.item!.quantity} ${row.item!.unit ?? 'szt.'} · ${money(row.item!.price)}`}</p>{/each}
						</div>
					</div>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingReceiptId = null}>{isPolish ? 'Anuluj' : 'Annuler'}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Zapisz zmiany' : 'Enregistrer')}</button></div>
				</form>
			{:else}
				<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="mb-2 font-semibold">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</h3>
					{#each selectedReceipt.items as item}
						<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{item.productName}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{item.quantity} {item.unit ?? ''} × {money(item.price / item.quantity)}</p></div><p class="shrink-0 text-sm font-bold">{money(item.price)}</p></div>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak zapisanych pozycji.' : 'Aucun article enregistré.'}</p>{/each}
				</section>
			{/if}
		{:else}
			<nav class="mb-5 grid grid-cols-3 gap-1 rounded-2xl p-1" style="background: var(--color-surface-container)">
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'overview' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'overview'}>{isPolish ? 'Przegląd' : 'Aperçu'}</button>
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'products' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'products'}>{isPolish ? 'Produkty' : 'Produits'}</button>
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'receipt' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'receipt'}>{isPolish ? 'Paragon' : 'Ticket'}</button>
			</nav>
			{#if error}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			{#if section === 'overview'}
				<div class="mb-5 grid grid-cols-3 gap-2">
					{#each [{ label: isPolish ? 'Produkty' : 'Produits', value: data.stats.productCount }, { label: isPolish ? 'Ceny' : 'Prix', value: data.stats.priceCount }, { label: isPolish ? 'Paragony' : 'Tickets', value: data.stats.receiptCount }] as stat}
						<div class="rounded-2xl p-3" style="background: var(--color-surface-container)"><p class="text-[11px]" style="color: var(--color-on-surface-variant)">{stat.label}</p><p class="mt-1 text-2xl font-bold tabular-nums">{stat.value}</p></div>
					{/each}
				</div>
				<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h2 class="font-semibold">{isPolish ? 'Ostatnie paragony' : 'Derniers tickets'}</h2>
					<div class="mt-3 grid grid-cols-2 gap-2"><input class="hub-input" placeholder={isPolish ? 'Szukaj sklepu…' : 'Rechercher un magasin…'} bind:value={receiptSearch}/><select class="hub-select" bind:value={receiptRange}><option value="all">{isPolish ? 'Wszystkie daty' : 'Toutes les dates'}</option><option value="7">7 dni</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
					{#if loading}<p class="py-5 text-center text-sm">Ładowanie…</p>{:else}
						{#each filteredReceipts as receipt}
							<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedReceiptId = receipt.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{receipt.storeName ?? (isPolish ? 'Zakupy' : 'Achats')}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.itemCount} {isPolish ? 'produktów' : 'articles'}</p></div><div class="flex shrink-0 items-center gap-2"><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total)}</strong><span style="color: var(--color-on-surface-variant)">›</span></div></button>
						{:else}<p class="py-5 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak pasujących paragonów.' : 'Aucun ticket correspondant.'}</p>{/each}
					{/if}
				</section>
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
					<div class="flex items-center justify-between gap-2"><h2 class="font-semibold">{isPolish ? 'Ostatnio dodane produkty' : 'Produits récents'}</h2><select class="hub-select" bind:value={productRange}><option value="all">{isPolish ? 'Wszystkie' : 'Tout'}</option><option value="7">7 dni</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
					{#each recentProducts as product}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedProductId = product.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateText(product.createdAt)}</p></div><strong class="text-sm">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</strong></button>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak produktów w tym okresie.' : 'Aucun produit pour cette période.'}</p>{/each}
				</section>
			{:else if section === 'products'}
				<form class="mb-5 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addProduct}>
					<h2 class="font-semibold">{isPolish ? 'Dodaj produkt' : 'Ajouter un produit'}</h2>
					<input class="hub-input" placeholder={isPolish ? 'Nazwa produktu *' : 'Nom du produit *'} bind:value={productName} maxlength="160" required/>
					<div class="grid grid-cols-2 gap-2"><input class="hub-input" placeholder={isPolish ? 'Marka' : 'Marque'} bind:value={productBrand}/><input class="hub-input" placeholder={isPolish ? 'Jednostka (np. 1 l)' : 'Unité (ex. 1 l)'} bind:value={productUnit}/></div>
					<input class="hub-input" placeholder={isPolish ? 'Kod kreskowy (opcjonalnie)' : 'Code-barres (facultatif)'} bind:value={productBarcode} inputmode="numeric"/>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Dodaj do katalogu' : 'Ajouter au catalogue')}</button>
				</form>
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)"><h2 class="mb-2 font-semibold">{isPolish ? 'Katalog produktów' : 'Catalogue de produits'} ({data.products.length})</h2>
					{#each data.products as product}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedProductId = product.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit].filter(Boolean).join(' · ')}</p></div><div class="shrink-0 text-right"><p class="text-sm font-semibold">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</p>{#if priceChange(product) !== null}<p class="text-xs font-semibold" style="color: {priceChange(product)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(product)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(product)!))}</p>{/if}</div></button>
					{:else}<p class="py-4 text-sm">{isPolish ? 'Brak produktów.' : 'Aucun produit.'}</p>{/each}
				</section>
			{:else}
				<form class="space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addReceipt}>
					<h2 class="font-semibold">{isPolish ? 'Dodaj paragon' : 'Ajouter un ticket'}</h2>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Wersja prototypowa: wprowadź pozycje ręcznie. Skanowanie dodamy później.' : 'Prototype : saisissez les articles manuellement. La numérisation viendra plus tard.'}</p>
					<input class="hub-input" placeholder={isPolish ? 'Sklep (np. E.Leclerc)' : 'Magasin (ex. E.Leclerc)'} bind:value={storeName}/>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="receipt-date">{isPolish ? 'Data zakupów' : 'Date des achats'}</label><input id="receipt-date" class="hub-input" type="date" bind:value={receiptDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="receipt-time">{isPolish ? 'Godzina zakupu' : 'Heure des achats'}</label><input id="receipt-time" class="hub-input" type="time" bind:value={receiptTime} required/></div></div>
					<div class="space-y-2">
						<label class="block text-xs font-semibold" for="receipt-lines">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</label>
						<div class="rounded-xl p-3 text-xs leading-relaxed" style="background: var(--color-surface); color: var(--color-on-surface-variant)">
							<strong class="block mb-1" style="color: var(--color-on-surface)">{isPolish ? 'Cena zawsze na końcu wiersza.' : 'Le prix toujours à la fin de la ligne.'}</strong>
							{isPolish ? 'Np. Mleko 1 l 1,29 · Masło 200 g 2,79 · Chleb 3,20. Ilość i jednostka są opcjonalne — domyślnie 1 szt. Możesz też nadal używać średników: Produkt; cena; ilość; jednostka.' : 'Ex. Lait 1 l 1,29 · Beurre 200 g 2,79 · Pain 3,20. Quantité et unité facultatives — 1 pièce par défaut. Les points-virgules restent acceptés.'}
						</div>
						<textarea id="receipt-lines" class="hub-input min-h-36 resize-y" bind:value={receiptLines} placeholder="Mleko 1 l 1,29&#10;Masło 200 g 2,79&#10;Chleb 3,20"></textarea>
						<div class="space-y-1 text-[11px]" style="color: var(--color-on-surface-variant)">
							<p>{isPolish ? `Rozpoznano: ${receiptItems.length} z ${parsedReceiptLines.length} pozycji.` : `Reconnu : ${receiptItems.length} sur ${parsedReceiptLines.length} articles.`}</p>
							{#each parsedReceiptLines as row}<p class={row.error ? 'text-red-500' : 'text-green-600'}>{row.error ? `⚠ Wiersz ${row.line}: ${row.error}` : `✓ ${row.item!.name} · ${row.item!.quantity} ${row.item!.unit ?? 'szt.'} · ${money(row.item!.price)}`}</p>{/each}
						</div>
					</div>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Zapisz paragon i ceny' : 'Enregistrer le ticket')}</button>
				</form>
			{/if}
		{/if}
	</div>
</div>
<AppBottomNav activeTab="shopping" showFab={false}/>
<style>
	.hub-input,.hub-select{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.hub-input:focus,.hub-select:focus{outline:2px solid var(--color-primary);outline-offset:1px}
</style>
, 'i'));
				if (quantityMatch) { name = quantityMatch[1].trim(); rawQuantity = quantityMatch[2]; unit = quantityMatch[3].toLocaleLowerCase(); }
			}
			const price = Number(rawPrice.replace(',', '.'));
			const quantity = rawQuantity ? Number(rawQuantity.replace(',', '.')) : 1;
			if (!name) return { ...row, item: null, error: 'Brak nazwy produktu' };
			if (!Number.isFinite(price) || price < 0) return { ...row, item: null, error: 'Nieprawidłowa cena' };
			if (!Number.isFinite(quantity) || quantity <= 0) return { ...row, item: null, error: 'Nieprawidłowa ilość' };
			return { ...row, item: { name, price, quantity, unit: unit || null }, error: null };
		});
	}
	const parsedReceiptLines = $derived(parseReceiptLines(receiptLines));
	const parsedReceiptEditLines = $derived(parseReceiptLines(receiptEditLines));
	const receiptItems = $derived(parsedReceiptLines.flatMap(row => row.item ? [row.item] : []));
	const receiptEditItems = $derived(parsedReceiptEditLines.flatMap(row => row.item ? [row.item] : []));

	async function addReceipt(event: SubmitEvent) {
		event.preventDefault();
		const items = receiptLines.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
			const [name, rawPrice, rawQuantity, unit] = line.split(';').map(value => value.trim());
			return { name, price: Number(rawPrice?.replace(',', '.')), quantity: rawQuantity ? Number(rawQuantity.replace(',', '.')) : 1, unit: unit || null };
		});
		if (!items.length || items.some(item => !item.name || !Number.isFinite(item.price) || item.price < 0 || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
			error = isPolish ? 'Sprawdź pozycje. Format: Produkt; cena; ilość; jednostka.' : 'Vérifiez les lignes : Produit; prix; quantité; unité.';
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeName, purchasedAt: new Date(`${receiptDate}T${receiptTime}`).getTime(), items }) });
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Import failed');
			receiptLines = ''; storeName = '';
			notice = isPolish ? `Paragon zapisany. Dodano ${result.itemCount} pozycji.` : `Ticket enregistré : ${result.itemCount} articles.`;
			section = 'overview'; selectedReceiptId = result.receiptId;
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Import failed'; }
		finally { saving = false; }
	}

	async function beginReceiptEdit(receipt: Receipt) {
		editingReceiptId = receipt.id;
		receiptEditStoreName = receipt.storeName ?? '';
		const purchased = new Date(receipt.purchasedAt);
		receiptEditDate = localDate(purchased);
		receiptEditTime = localTime(purchased);
		receiptEditLines = receipt.items.map(item => `${item.productName}; ${String(item.price).replace('.', ',')}; ${String(item.quantity).replace('.', ',')}; ${item.unit ?? ''}`).join('\n');
		error = ''; notice = '';
	}

	async function saveReceiptEdit(event: SubmitEvent) {
		event.preventDefault();
		if (!editingReceiptId) return;
		const items = receiptEditLines.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
			const [name, rawPrice, rawQuantity, unit] = line.split(';').map(value => value.trim());
			return { name, price: Number(rawPrice?.replace(',', '.')), quantity: rawQuantity ? Number(rawQuantity.replace(',', '.')) : 1, unit: unit || null };
		});
		if (!items.length || items.some(item => !item.name || !Number.isFinite(item.price) || item.price < 0 || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
			error = isPolish ? 'Sprawdź pozycje. Format: Produkt; cena; ilość; jednostka.' : 'Vérifiez les lignes : Produit; prix; quantité; unité.';
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch(`/api/shopping-hub/receipts/${editingReceiptId}`, {
				method: 'PUT', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ storeName: receiptEditStoreName, purchasedAt: new Date(`${receiptEditDate}T${receiptEditTime}`).getTime(), items })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Update failed');
			editingReceiptId = null;
			notice = isPolish ? 'Paragon został poprawiony.' : 'Ticket mis à jour.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Update failed'; }
		finally { saving = false; }
	}

</script>

<svelte:head>
	<title>{isPolish ? 'Zakupy i ceny · Groly' : 'Achats et prix · Groly'}</title>
	<meta name="description" content={isPolish ? 'Katalog produktów i historia cen zakupów.' : 'Catalogue de produits et historique des prix.'} />
</svelte:head>

<div class="min-h-dvh px-4 pt-5 pb-28" style="background: var(--color-bg); color: var(--color-on-surface);">
	<div class="mx-auto w-full max-w-[430px]">
		<header class="mb-6 flex items-center justify-between">
			<div><p class="text-xs font-semibold uppercase tracking-[0.16em]" style="color: var(--color-primary)">Groly</p><h1 class="mt-1 text-2xl font-bold tracking-tight">{isPolish ? 'Zakupy i ceny' : 'Achats et prix'}</h1><p class="mt-1 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Twój katalog produktów i historia cen.' : 'Votre catalogue et historique des prix.'}</p></div>
			<div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: color-mix(in srgb, var(--color-primary) 13%, transparent); color: var(--color-primary)">
				<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L22 7H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/></svg>
			</div>
		</header>

		{#if selectedProduct}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedProductId = null}>← {isPolish ? 'Wróć do produktów' : 'Retour aux produits'}</button>
			<div class="mb-4 flex flex-wrap gap-2">
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={beginProductEdit} disabled={saving}>{isPolish ? 'Edytuj produkt' : 'Modifier le produit'}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => { mergeOpen = !mergeOpen; mergeSearch = ''; showAllMergeTargets = false; }} disabled={saving}>{isPolish ? 'Scal z innym produktem' : 'Fusionner avec un produit'}</button>
				<button class="rounded-xl px-3 py-2 text-sm font-semibold disabled:opacity-50" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)" onclick={deleteProduct} disabled={saving}>{saving ? '…' : (isPolish ? 'Usuń produkt' : 'Supprimer le produit')}</button>
			</div>
			{#if editingProduct}
				<form class="mb-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveProductEdit}>
					<h3 class="font-semibold">{isPolish ? 'Edytuj dane produktu' : 'Modifier les informations du produit'}</h3>
					<label class="block text-xs font-medium">{isPolish ? 'Nazwa produktu' : 'Nom du produit'}</label>
					<input class="hub-input" bind:value={productEditName} maxlength="160" required/>
					<div class="grid grid-cols-2 gap-2">
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Marka' : 'Marque'}</label><input class="hub-input" bind:value={productEditBrand} maxlength="120"/></div>
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Jednostka / opakowanie' : 'Unité / conditionnement'}</label><input class="hub-input" bind:value={productEditUnit} maxlength="80"/></div>
					</div>
					<div class="border-t pt-3 space-y-3" style="border-color: var(--color-outline-variant)">
						<h4 class="text-sm font-semibold">{isPolish ? 'Dodaj cenę (opcjonalnie)' : 'Ajouter un prix (facultatif)'}</h4>
						<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Cena' : 'Prix'} (€)</label><input class="hub-input" type="text" inputmode="decimal" bind:value={productEditPrice} placeholder={isPolish ? 'Pozostaw puste, jeśli nie znasz ceny' : 'Laisser vide si le prix est inconnu'}/></div>
						<div class="grid grid-cols-2 gap-2">
							<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Sklep (opcjonalnie)' : 'Magasin (facultatif)'}</label><input class="hub-input" bind:value={productEditStore} maxlength="100"/></div>
							<div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Data (opcjonalnie)' : 'Date (facultative)'}</label><input class="hub-input" type="date" bind:value={productEditDate}/></div>
						</div>
						<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Podanie ceny doda nowy wpis do historii (ilość: 1). Bez daty zostanie użyta dzisiejsza data. Sklep i data nie są wymagane.' : 'Le prix ajouté créera une nouvelle entrée dans l’historique (quantité : 1). La date du jour sera utilisée si elle n’est pas précisée. Magasin et date facultatifs.'}</p>
					</div>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Zmiana danych produktu nie modyfikuje wcześniejszych cen, paragonów ani przypisanych kodów kreskowych.' : 'La modification des informations ne change pas les anciens prix, tickets ni codes-barres associés.'}</p>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingProduct = false}>{isPolish ? 'Anuluj' : 'Annuler'}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !productEditName.trim()}>{saving ? '…' : (isPolish ? 'Zapisz zmiany' : 'Enregistrer')}</button></div>
				</form>
			{/if}
			{#if mergeOpen}
				<section class="mb-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="font-semibold">{isPolish ? 'Wybierz produkt docelowy' : 'Choisir le produit cible'}</h3>
					<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Trzy najbardziej podobne propozycje. Możesz też wyszukać dowolny produkt.' : 'Trois suggestions similaires. Vous pouvez aussi rechercher un produit.'}</p>
					<input class="hub-input mt-3" placeholder={isPolish ? 'Szukaj w całym katalogu…' : 'Rechercher dans le catalogue…'} bind:value={mergeSearch}/>
					{#each (showAllMergeTargets || mergeSearch ? mergeCandidates : mergeCandidates.slice(0,3)) as candidate}
						<button class="flex w-full items-center justify-between gap-2 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => mergeProduct(candidate.product.id)} disabled={saving}>
							<span class="min-w-0"><span class="block truncate text-sm font-semibold">{candidate.product.name}</span><span class="block text-xs" style="color: var(--color-on-surface-variant)">{[candidate.product.brand, candidate.product.unit].filter(Boolean).join(' · ')} · {candidate.product.priceHistory.length} {isPolish ? 'cen' : 'prix'}</span></span><span>›</span>
						</button>
					{:else}<p class="py-3 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Nie znaleziono produktów.' : 'Aucun produit trouvé.'}</p>{/each}
					{#if !mergeSearch && !showAllMergeTargets && mergeCandidates.length > 3}<button class="mt-2 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => showAllMergeTargets = true}>{isPolish ? 'Pokaż wszystkie produkty' : 'Afficher tous les produits'} ({mergeCandidates.length})</button>{/if}
					<button class="mt-3 text-sm" style="color: var(--color-on-surface-variant)" onclick={() => mergeOpen = false}>{isPolish ? 'Anuluj' : 'Annuler'}</button>
				</section>
			{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Szczegóły produktu' : 'Détail du produit'}</p><h2 class="mt-1 text-xl font-bold">{selectedProduct.name}</h2>
				{#if selectedProduct.brand}<p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedProduct.brand}</p>{/if}
				{#if selectedProduct.barcodes?.length}
					<div class="mt-2"><p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Kody kreskowe przypisane do produktu' : 'Codes-barres associés'}</p><div class="mt-1 flex flex-wrap gap-1">{#each selectedProduct.barcodes as code}<span class="rounded-lg px-2 py-1 text-xs" style="background: var(--color-surface)">{code}</span>{/each}</div></div>
				{/if}
				<form class="mt-3 flex gap-2" onsubmit={(event) => { event.preventDefault(); void addProductBarcode(); }}>
					<input class="hub-input min-w-0" placeholder={isPolish ? 'Dodaj kolejny kod kreskowy' : 'Ajouter un autre code-barres'} bind:value={newProductBarcode} inputmode="numeric" maxlength="14"/>
					<button class="shrink-0 rounded-xl px-3 text-xs font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving || !newProductBarcode.trim()}>{isPolish ? 'Dodaj kod' : 'Ajouter'}</button>
				</form>
				<div class="mt-4 flex items-end justify-between"><div><p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Ostatnia cena jednostkowa' : 'Dernier prix unitaire'}</p><p class="text-3xl font-bold tabular-nums">{selectedProduct.latestPrice ? money(selectedProduct.latestPrice.price / selectedProduct.latestPrice.quantity) : '—'}</p></div>
					{#if priceChange(selectedProduct) !== null}<span class="rounded-full px-3 py-1 text-sm font-semibold" style="background: {priceChange(selectedProduct)! > 0 ? 'color-mix(in srgb, var(--color-error) 12%, transparent)' : priceChange(selectedProduct)! < 0 ? 'color-mix(in srgb, #16a34a 12%, transparent)' : 'var(--color-surface)'}; color: {priceChange(selectedProduct)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(selectedProduct)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(selectedProduct)!))}</span>{/if}
				</div>
				<p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{selectedProduct.latestPrice?.storeName ?? '—'} · {selectedProduct.latestPrice ? dateTimeText(selectedProduct.latestPrice.purchasedAt) : '—'}</p>
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<div class="flex items-center justify-between gap-2"><h3 class="font-semibold">{isPolish ? 'Historia cen' : 'Historique des prix'}</h3><select class="hub-select" bind:value={chartRange}><option value="all">{isPolish ? 'Cała historia' : 'Tout'}</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="180">6 {isPolish ? 'miesięcy' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
				{#if chartHistory.length === 0}<p class="py-8 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak danych w wybranym okresie.' : 'Aucune donnée pour cette période.'}</p>
				{:else}
					<div class="mt-4">
						<svg viewBox="0 0 300 112" role="img" aria-label={isPolish ? 'Liniowy wykres historii cen' : 'Graphique linéaire de l’historique des prix'} class="w-full overflow-visible">
							<line x1="12" y1="20" x2="288" y2="20" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="56" x2="288" y2="56" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/><line x1="12" y1="92" x2="288" y2="92" stroke="var(--color-outline-variant)" stroke-dasharray="3 4"/>
							{#if chartHistory.length > 1}<polyline points={chartPoints} fill="none" stroke="var(--color-primary)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>{/if}
							{#each chartHistory as price, i}
								{@const coords = chartPoints.split(' ')[i]?.split(',') ?? ['50','50']}
								<circle cx={coords[0]} cy={coords[1]} r="4" fill="var(--color-primary)" stroke="var(--color-surface-container)" stroke-width="2"><title>{money(price.price / price.quantity)} · {price.storeName ?? '—'} · {dateTimeText(price.purchasedAt)}</title></circle>
							{/each}
						</svg>
						<div class="mt-2 flex justify-between text-[10px]" style="color: var(--color-on-surface-variant)"><span>{dateText(chartHistory[0].purchasedAt)}</span><span>{dateText(chartHistory[chartHistory.length - 1].purchasedAt)}</span></div>
						{#if chartHistory.length === 1}<p class="mt-2 text-center text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Dodaj kolejny zakup, aby zobaczyć trend.' : 'Ajoutez un autre achat pour voir la tendance.'}</p>{/if}
					</div>
				{/if}
			</section>
			<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h3 class="mb-2 font-semibold">{isPolish ? 'Poprzednie zakupy' : 'Achats précédents'}</h3>
				{#each selectedProduct.priceHistory as price}
					<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div><p class="text-sm font-medium">{price.storeName ?? (isPolish ? 'Sklep nieznany' : 'Magasin inconnu')}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(price.purchasedAt)} · {price.quantity} {price.unit ?? selectedProduct.unit ?? ''}</p></div><p class="text-sm font-bold tabular-nums">{money(price.price / price.quantity)}</p></div>
				{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak historii cen.' : 'Aucun historique.'}</p>{/each}
			</section>
		{:else if selectedReceipt}
			<button class="mb-4 text-sm font-semibold" style="color: var(--color-primary)" onclick={() => selectedReceiptId = null}>← {isPolish ? 'Wróć do paragonów' : 'Retour aux tickets'}</button>
			{#if error}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-3 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(selectedReceipt.purchasedAt)}</p><h2 class="mt-1 text-xl font-bold">{selectedReceipt.storeName ?? (isPolish ? 'Zakupy' : 'Achats')}</h2>
				<div class="mt-3 flex items-center justify-between gap-3"><div><p class="text-sm" style="color: var(--color-on-surface-variant)">{selectedReceipt.itemCount} {isPolish ? 'pozycji' : 'articles'}</p><strong>{selectedReceipt.total === null ? '—' : money(selectedReceipt.total)}</strong></div>
					<button class="rounded-xl px-3 py-2 text-sm font-semibold" style="background: var(--color-primary); color: var(--color-on-primary)" onclick={() => beginReceiptEdit(selectedReceipt)}>{isPolish ? 'Edytuj paragon' : 'Modifier le ticket'}</button>
				</div>
			</section>
			{#if editingReceiptId === selectedReceipt.id}
				<form class="mt-4 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={saveReceiptEdit}>
					<h3 class="font-semibold">{isPolish ? 'Popraw dane paragonu' : 'Modifier le ticket'}</h3>
					<input class="hub-input" placeholder={isPolish ? 'Sklep' : 'Magasin'} bind:value={receiptEditStoreName}/>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Data zakupów' : 'Date des achats'}</label><input class="hub-input" type="date" bind:value={receiptEditDate} required/></div><div><label class="mb-1 block text-xs font-medium">{isPolish ? 'Godzina' : 'Heure'}</label><input class="hub-input" type="time" bind:value={receiptEditTime} required/></div></div>
					<label class="block text-xs font-medium">{isPolish ? 'Pozycje: nazwa; cena; ilość; jednostka' : 'Articles : nom; prix; quantité; unité'}</label>
					<textarea class="hub-input min-h-40 resize-y" bind:value={receiptEditLines} required></textarea>
					<div class="flex gap-2"><button type="button" class="flex-1 rounded-xl py-3 text-sm font-semibold" style="background: var(--color-surface); color: var(--color-on-surface)" onclick={() => editingReceiptId = null}>{isPolish ? 'Anuluj' : 'Annuler'}</button><button class="flex-1 rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Zapisz zmiany' : 'Enregistrer')}</button></div>
				</form>
			{:else}
				<section class="mt-4 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h3 class="mb-2 font-semibold">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</h3>
					{#each selectedReceipt.items as item}
						<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)"><div class="min-w-0"><p class="truncate text-sm font-medium">{item.productName}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{item.quantity} {item.unit ?? ''} × {money(item.price / item.quantity)}</p></div><p class="shrink-0 text-sm font-bold">{money(item.price)}</p></div>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak zapisanych pozycji.' : 'Aucun article enregistré.'}</p>{/each}
				</section>
			{/if}
		{:else}
			<nav class="mb-5 grid grid-cols-3 gap-1 rounded-2xl p-1" style="background: var(--color-surface-container)">
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'overview' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'overview'}>{isPolish ? 'Przegląd' : 'Aperçu'}</button>
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'products' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'products'}>{isPolish ? 'Produkty' : 'Produits'}</button>
				<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'receipt' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'receipt'}>{isPolish ? 'Paragon' : 'Ticket'}</button>
			</nav>
			{#if error}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>{/if}
			{#if notice}<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>{/if}
			{#if section === 'overview'}
				<div class="mb-5 grid grid-cols-3 gap-2">
					{#each [{ label: isPolish ? 'Produkty' : 'Produits', value: data.stats.productCount }, { label: isPolish ? 'Ceny' : 'Prix', value: data.stats.priceCount }, { label: isPolish ? 'Paragony' : 'Tickets', value: data.stats.receiptCount }] as stat}
						<div class="rounded-2xl p-3" style="background: var(--color-surface-container)"><p class="text-[11px]" style="color: var(--color-on-surface-variant)">{stat.label}</p><p class="mt-1 text-2xl font-bold tabular-nums">{stat.value}</p></div>
					{/each}
				</div>
				<section class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
					<h2 class="font-semibold">{isPolish ? 'Ostatnie paragony' : 'Derniers tickets'}</h2>
					<div class="mt-3 grid grid-cols-2 gap-2"><input class="hub-input" placeholder={isPolish ? 'Szukaj sklepu…' : 'Rechercher un magasin…'} bind:value={receiptSearch}/><select class="hub-select" bind:value={receiptRange}><option value="all">{isPolish ? 'Wszystkie daty' : 'Toutes les dates'}</option><option value="7">7 dni</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
					{#if loading}<p class="py-5 text-center text-sm">Ładowanie…</p>{:else}
						{#each filteredReceipts as receipt}
							<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedReceiptId = receipt.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{receipt.storeName ?? (isPolish ? 'Zakupy' : 'Achats')}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateTimeText(receipt.purchasedAt)} · {receipt.itemCount} {isPolish ? 'produktów' : 'articles'}</p></div><div class="flex shrink-0 items-center gap-2"><strong class="text-sm">{receipt.total === null ? '—' : money(receipt.total)}</strong><span style="color: var(--color-on-surface-variant)">›</span></div></button>
						{:else}<p class="py-5 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak pasujących paragonów.' : 'Aucun ticket correspondant.'}</p>{/each}
					{/if}
				</section>
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)">
					<div class="flex items-center justify-between gap-2"><h2 class="font-semibold">{isPolish ? 'Ostatnio dodane produkty' : 'Produits récents'}</h2><select class="hub-select" bind:value={productRange}><option value="all">{isPolish ? 'Wszystkie' : 'Tout'}</option><option value="7">7 dni</option><option value="30">30 dni</option><option value="90">3 {isPolish ? 'miesiące' : 'mois'}</option><option value="365">{isPolish ? 'Rok' : '1 an'}</option></select></div>
					{#each recentProducts as product}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedProductId = product.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateText(product.createdAt)}</p></div><strong class="text-sm">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</strong></button>
					{:else}<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak produktów w tym okresie.' : 'Aucun produit pour cette période.'}</p>{/each}
				</section>
			{:else if section === 'products'}
				<form class="mb-5 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addProduct}>
					<h2 class="font-semibold">{isPolish ? 'Dodaj produkt' : 'Ajouter un produit'}</h2>
					<input class="hub-input" placeholder={isPolish ? 'Nazwa produktu *' : 'Nom du produit *'} bind:value={productName} maxlength="160" required/>
					<div class="grid grid-cols-2 gap-2"><input class="hub-input" placeholder={isPolish ? 'Marka' : 'Marque'} bind:value={productBrand}/><input class="hub-input" placeholder={isPolish ? 'Jednostka (np. 1 l)' : 'Unité (ex. 1 l)'} bind:value={productUnit}/></div>
					<input class="hub-input" placeholder={isPolish ? 'Kod kreskowy (opcjonalnie)' : 'Code-barres (facultatif)'} bind:value={productBarcode} inputmode="numeric"/>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Dodaj do katalogu' : 'Ajouter au catalogue')}</button>
				</form>
				<section class="rounded-2xl p-4" style="background: var(--color-surface-container)"><h2 class="mb-2 font-semibold">{isPolish ? 'Katalog produktów' : 'Catalogue de produits'} ({data.products.length})</h2>
					{#each data.products as product}
						<button class="flex w-full items-center justify-between gap-3 border-t py-3 text-left" style="border-color: var(--color-outline-variant)" onclick={() => selectedProductId = product.id}><div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.unit].filter(Boolean).join(' · ')}</p></div><div class="shrink-0 text-right"><p class="text-sm font-semibold">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</p>{#if priceChange(product) !== null}<p class="text-xs font-semibold" style="color: {priceChange(product)! > 0 ? 'var(--color-error)' : '#16a34a'}">{priceChange(product)! > 0 ? '↑' : '↓'} {money(Math.abs(priceChange(product)!))}</p>{/if}</div></button>
					{:else}<p class="py-4 text-sm">{isPolish ? 'Brak produktów.' : 'Aucun produit.'}</p>{/each}
				</section>
			{:else}
				<form class="space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addReceipt}>
					<h2 class="font-semibold">{isPolish ? 'Dodaj paragon' : 'Ajouter un ticket'}</h2>
					<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Wersja prototypowa: wprowadź pozycje ręcznie. Skanowanie dodamy później.' : 'Prototype : saisissez les articles manuellement. La numérisation viendra plus tard.'}</p>
					<input class="hub-input" placeholder={isPolish ? 'Sklep (np. E.Leclerc)' : 'Magasin (ex. E.Leclerc)'} bind:value={storeName}/>
					<div class="grid grid-cols-2 gap-2"><div><label class="mb-1 block text-xs font-medium" for="receipt-date">{isPolish ? 'Data zakupów' : 'Date des achats'}</label><input id="receipt-date" class="hub-input" type="date" bind:value={receiptDate} required/></div><div><label class="mb-1 block text-xs font-medium" for="receipt-time">{isPolish ? 'Godzina zakupu' : 'Heure des achats'}</label><input id="receipt-time" class="hub-input" type="time" bind:value={receiptTime} required/></div></div>
					<label class="block text-xs font-medium" for="receipt-lines">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</label><textarea id="receipt-lines" class="hub-input min-h-36 resize-y" bind:value={receiptLines} placeholder="Mleko półtłuste 1 l; 1,15; 2; szt.&#10;Masło 250 g; 2,15; 1; szt." required></textarea>
					<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{isPolish ? 'Format: nazwa; cena całej pozycji; ilość; jednostka.' : 'Format : nom; prix de la ligne; quantité; unité.'}</p>
					<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? '…' : (isPolish ? 'Zapisz paragon i ceny' : 'Enregistrer le ticket')}</button>
				</form>
			{/if}
		{/if}
	</div>
</div>
<AppBottomNav activeTab="shopping" showFab={false}/>
<style>
	.hub-input,.hub-select{width:100%;min-height:44px;border-radius:12px;padding:10px 12px;background:var(--color-surface);color:var(--color-on-surface);border:1px solid var(--color-outline-variant);font:inherit;font-size:14px}
	.hub-input:focus,.hub-select:focus{outline:2px solid var(--color-primary);outline-offset:1px}
</style>
