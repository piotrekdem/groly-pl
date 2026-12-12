<script lang="ts">
	import { onMount } from 'svelte';
	import { currentLang } from '#lib/i18n.svelte';
	import AppBottomNav from '#lib/components/AppBottomNav.svelte';

	type Price = { price: number; quantity: number; storeName: string | null; purchasedAt: number; currency: string };
	type Product = { id: string; name: string; brand: string | null; barcode: string | null; unit: string | null; latestPrice: Price | null };
	type Receipt = { id: string; storeName: string | null; purchasedAt: number; total: number | null; currency: string; source: string };
	type HubData = { products: Product[]; receipts: Receipt[]; stats: { productCount: number; priceCount: number; receiptCount: number } };

	let data = $state<HubData>({ products: [], receipts: [], stats: { productCount: 0, priceCount: 0, receiptCount: 0 } });
	let loading = $state(true);
	let saving = $state(false);
	let error = $state('');
	let notice = $state('');
	let section = $state<'overview' | 'products' | 'receipt'>('overview');
	let productName = $state('');
	let productBrand = $state('');
	let productBarcode = $state('');
	let productUnit = $state('');
	let storeName = $state('');
	let receiptDate = $state(new Date().toISOString().slice(0, 10));
	let receiptLines = $state('');
	const isPolish = $derived(currentLang() === 'pl');
	const money = (value: number) => new Intl.NumberFormat(isPolish ? 'pl-PL' : 'fr-FR', { style: 'currency', currency: 'EUR' }).format(value);
	const dateText = (value: number) => new Intl.DateTimeFormat(isPolish ? 'pl-PL' : 'fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));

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
			const response = await fetch('/api/shopping-hub', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name: productName, brand: productBrand, barcode: productBarcode, unit: productUnit })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Save failed');
			productName = ''; productBrand = ''; productBarcode = ''; productUnit = '';
			notice = isPolish ? 'Produkt dodany do katalogu.' : 'Produit ajouté au catalogue.';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Save failed'; }
		finally { saving = false; }
	}

	async function addReceipt(event: SubmitEvent) {
		event.preventDefault();
		const items = receiptLines.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
			const [name, rawPrice, rawQuantity, unit] = line.split(';').map(value => value.trim());
			return { name, price: Number(rawPrice?.replace(',', '.')), quantity: rawQuantity ? Number(rawQuantity.replace(',', '.')) : 1, unit: unit || null };
		});
		if (!items.length || items.some(item => !item.name || !Number.isFinite(item.price) || item.price < 0 || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
			error = isPolish
				? 'Sprawdź pozycje. Każda linia powinna mieć format: Produkt; cena; ilość; jednostka.'
				: 'Vérifiez les lignes : Produit; prix; quantité; unité.';
			return;
		}
		saving = true; error = ''; notice = '';
		try {
			const response = await fetch('/api/shopping-hub/receipts', {
				method: 'POST', headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ storeName, purchasedAt: new Date(receiptDate + 'T12:00:00').getTime(), items })
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? 'Import failed');
			receiptLines = ''; storeName = '';
			notice = isPolish ? `Paragon zapisany. Dodano ${result.itemCount} pozycji.` : `Ticket enregistré : ${result.itemCount} articles.`;
			section = 'overview';
			await loadData();
		} catch (e) { error = e instanceof Error ? e.message : 'Import failed'; }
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
			<div>
				<p class="text-xs font-semibold uppercase tracking-[0.16em]" style="color: var(--color-primary)">Groly</p>
				<h1 class="mt-1 text-2xl font-bold tracking-tight">{isPolish ? 'Zakupy i ceny' : 'Achats et prix'}</h1>
				<p class="mt-1 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Twój katalog produktów i historia cen.' : 'Votre catalogue et historique des prix.'}</p>
			</div>
			<div class="flex h-12 w-12 items-center justify-center rounded-2xl" style="background: color-mix(in srgb, var(--color-primary) 13%, transparent); color: var(--color-primary)">
				<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h2l2.2 11.2a2 2 0 0 0 2 1.6h8.9a2 2 0 0 0 2-1.6L22 7H6"/><circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/><path d="M9 10h9"/></svg>
			</div>
		</header>

		<nav class="mb-5 grid grid-cols-3 gap-1 rounded-2xl p-1" style="background: var(--color-surface-container);">
			<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'overview' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'overview'}>{isPolish ? 'Przegląd' : 'Aperçu'}</button>
			<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'products' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'products'}>{isPolish ? 'Produkty' : 'Produits'}</button>
			<button class="rounded-xl px-2 py-2.5 text-xs font-semibold" style:background={section === 'receipt' ? 'var(--color-surface)' : 'transparent'} onclick={() => section = 'receipt'}>{isPolish ? 'Paragon' : 'Ticket'}</button>
		</nav>

		{#if error}
			<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="alert" style="background: color-mix(in srgb, var(--color-error) 12%, transparent); color: var(--color-error)">{error}</div>
		{/if}
		{#if notice}
			<div class="mb-4 rounded-xl px-3 py-2 text-sm" role="status" style="background: color-mix(in srgb, var(--color-primary) 12%, transparent); color: var(--color-primary)">{notice}</div>
		{/if}

		{#if section === 'overview'}
			<div class="mb-5 grid grid-cols-3 gap-2">
				{#each [{ label: isPolish ? 'Produkty' : 'Produits', value: data.stats.productCount }, { label: isPolish ? 'Ceny' : 'Prix', value: data.stats.priceCount }, { label: isPolish ? 'Paragony' : 'Tickets', value: data.stats.receiptCount }] as stat}
					<div class="rounded-2xl p-3" style="background: var(--color-surface-container)">
						<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{stat.label}</p>
						<p class="mt-1 text-2xl font-bold tabular-nums">{stat.value}</p>
					</div>
				{/each}
			</div>
			<div class="mb-5 rounded-2xl p-4" style="background: var(--color-surface-container)">
				<div class="flex items-center justify-between">
					<div><h2 class="font-semibold">{isPolish ? 'Ostatnio dodane produkty' : 'Produits récents'}</h2><p class="mt-1 text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Ostatnia zapisana cena' : 'Dernier prix enregistré'}</p></div>
					<button class="text-sm font-semibold" style="color: var(--color-primary)" onclick={() => section = 'products'}>{isPolish ? 'Wszystkie' : 'Tout voir'}</button>
				</div>
				{#if loading}
					<p class="py-6 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Ładowanie…' : 'Chargement…'}</p>
				{:else if data.products.length === 0}
					<p class="py-6 text-center text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Katalog jest jeszcze pusty. Dodaj pierwszy produkt lub wprowadź paragon.' : 'Catalogue vide. Ajoutez un produit ou saisissez un ticket.'}</p>
				{:else}
					<div class="mt-3 divide-y" style="border-color: var(--color-outline-variant)">
						{#each data.products.slice(0, 6) as product}
							<div class="flex items-center justify-between gap-3 py-3">
								<div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{product.brand ?? product.unit ?? (isPolish ? 'Produkt' : 'Produit')}</p></div>
								<div class="shrink-0 text-right"><p class="text-sm font-bold tabular-nums">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</p><p class="text-[10px]" style="color: var(--color-on-surface-variant)">{product.latestPrice ? dateText(product.latestPrice.purchasedAt) : (isPolish ? 'Brak ceny' : 'Sans prix')}</p></div>
							</div>
						{/each}
					</div>
				{/if}
			</div>
			<div class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h2 class="font-semibold">{isPolish ? 'Ostatnie paragony' : 'Derniers tickets'}</h2>
				{#if data.receipts.length === 0}
					<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Tutaj pojawią się zaimportowane paragony.' : 'Vos tickets importés apparaîtront ici.'}</p>
				{:else}
					{#each data.receipts as receipt}
						<div class="flex items-center justify-between gap-3 border-t py-3 first:mt-3" style="border-color: var(--color-outline-variant)">
							<div><p class="text-sm font-medium">{receipt.storeName ?? (isPolish ? 'Zakupy' : 'Achats')}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{dateText(receipt.purchasedAt)}</p></div>
							<p class="text-sm font-bold tabular-nums">{receipt.total === null ? '—' : money(receipt.total)}</p>
						</div>
					{/each}
				{/if}
			</div>
		{:else if section === 'products'}
			<form class="mb-5 space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addProduct}>
				<h2 class="font-semibold">{isPolish ? 'Dodaj produkt' : 'Ajouter un produit'}</h2>
				<input class="hub-input" placeholder={isPolish ? 'Nazwa produktu *' : 'Nom du produit *'} bind:value={productName} maxlength="160" required />
				<div class="grid grid-cols-2 gap-2"><input class="hub-input" placeholder={isPolish ? 'Marka' : 'Marque'} bind:value={productBrand} /><input class="hub-input" placeholder={isPolish ? 'Jednostka (np. 1 l)' : 'Unité (ex. 1 l)'} bind:value={productUnit} /></div>
				<input class="hub-input" placeholder={isPolish ? 'Kod kreskowy (opcjonalnie)' : 'Code-barres (facultatif)'} bind:value={productBarcode} inputmode="numeric" />
				<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? (isPolish ? 'Zapisywanie…' : 'Enregistrement…') : (isPolish ? 'Dodaj do katalogu' : 'Ajouter au catalogue')}</button>
			</form>
			<div class="rounded-2xl p-4" style="background: var(--color-surface-container)">
				<h2 class="mb-2 font-semibold">{isPolish ? 'Katalog produktów' : 'Catalogue de produits'} <span class="text-xs font-normal" style="color: var(--color-on-surface-variant)">({data.products.length})</span></h2>
				{#each data.products as product}
					<div class="flex items-center justify-between gap-3 border-t py-3" style="border-color: var(--color-outline-variant)">
						<div class="min-w-0"><p class="truncate text-sm font-medium">{product.name}</p><p class="text-xs" style="color: var(--color-on-surface-variant)">{[product.brand, product.barcode, product.unit].filter(Boolean).join(' · ')}</p></div>
						<p class="shrink-0 text-sm font-semibold tabular-nums">{product.latestPrice ? money(product.latestPrice.price / product.latestPrice.quantity) : '—'}</p>
					</div>
				{:else}
					<p class="py-4 text-sm" style="color: var(--color-on-surface-variant)">{isPolish ? 'Brak produktów.' : 'Aucun produit.'}</p>
				{/each}
			</div>
		{:else}
			<form class="space-y-3 rounded-2xl p-4" style="background: var(--color-surface-container)" onsubmit={addReceipt}>
				<h2 class="font-semibold">{isPolish ? 'Dodaj paragon' : 'Ajouter un ticket'}</h2>
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{isPolish ? 'Wersja prototypowa: wprowadź pozycje ręcznie. Skanowanie zdjęcia i automatyczny odczyt dodamy w kolejnym etapie.' : 'Prototype : saisissez les articles manuellement. La lecture automatique des photos viendra dans une prochaine étape.'}</p>
				<input class="hub-input" placeholder={isPolish ? 'Sklep (np. E.Leclerc)' : 'Magasin (ex. E.Leclerc)'} bind:value={storeName} />
				<label class="block text-xs font-medium" for="receipt-date">{isPolish ? 'Data zakupów' : 'Date des achats'}</label>
				<input id="receipt-date" class="hub-input" type="date" bind:value={receiptDate} required />
				<label class="block text-xs font-medium" for="receipt-lines">{isPolish ? 'Pozycje paragonu' : 'Articles du ticket'}</label>
				<textarea id="receipt-lines" class="hub-input min-h-36 resize-y" bind:value={receiptLines} placeholder={isPolish ? 'Mleko półtłuste 1 l; 1,15; 2; szt.\nMasło 250 g; 2,15; 1; szt.' : 'Lait demi-écrémé 1 l; 1,15; 2; pièce'} required></textarea>
				<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{isPolish ? 'Format jednej linii: nazwa; cena całej pozycji; ilość; jednostka. Cena może zawierać przecinek.' : 'Format : nom; prix de la ligne; quantité; unité.'}</p>
				<button class="w-full rounded-xl py-3 text-sm font-semibold disabled:opacity-50" style="background: var(--color-primary); color: var(--color-on-primary)" disabled={saving}>{saving ? (isPolish ? 'Zapisywanie…' : 'Enregistrement…') : (isPolish ? 'Zapisz paragon i ceny' : 'Enregistrer le ticket')}</button>
			</form>
		{/if}
	</div>
</div>

<AppBottomNav activeTab="shopping" showFab={false} />

<style>
	.hub-input {
		width: 100%; min-height: 44px; border-radius: 12px; padding: 10px 12px;
		background: var(--color-surface); color: var(--color-on-surface);
		border: 1px solid var(--color-outline-variant); font: inherit; font-size: 14px;
	}
	.hub-input:focus { outline: 2px solid var(--color-primary); outline-offset: 1px; }
</style>
