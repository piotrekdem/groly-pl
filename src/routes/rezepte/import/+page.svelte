<script lang="ts">
	import RecipeCategoryPicker from '#lib/components/recipe/RecipeCategoryPicker.svelte';
	import RecipeFormViewport from '#lib/components/recipe/RecipeFormViewport.svelte';
	import { recipeCategoryChoiceValid, type RecipeCategoryChoice } from '#lib/recipeCategories';
	import { recipeCategoryErrorMessage } from '#lib/recipeCategoryUi';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { currentLang, t } from '#lib/i18n.svelte';
	import { userSettings } from '#lib/userSettings.svelte';
	import RecipeSourcesPanel, { type OwnRecipeSource, type SourceCheck } from '#lib/components/recipe/RecipeSourcesPanel.svelte';
	import { RECIPE_SOURCE_LOCALES, type RecipeSourceInput } from '#lib/recipeSources';

	type ParsedRecipe = {
		title: string;
		description: string | null;
		imageUrl: string | null;
		sourceUrl: string;
		servings: number;
		prepTime: number | null;
		cookTime: number | null;
		ingredients: Array<{ amount: string | null; unit: string | null; name: string }>;
		steps: Array<{ stepNumber: number; text: string }>;
	};

	let url = $state('');
	let loading = $state(false);
	let error = $state('');
	let category = $state<RecipeCategoryChoice>({ categoryId: null });
	const categoryValid = $derived(recipeCategoryChoiceValid(category));
	let parsed = $state<ParsedRecipe | null>(null);
	let saving = $state(false);
	// The person's own recipe sites, kept per account on the server (recipe_sources).
	let ownSources = $state<OwnRecipeSource[]>([]);
	async function loadOwnSources() {
		const response = await fetch('/api/recipe-sources').catch(() => null);
		if (response?.ok) ownSources = (await response.json()).sources;
	}
	/** Sites kept in the account settings by earlier versions move to the server once. */
	async function moveSettingsSources() {
		for (const locale of RECIPE_SOURCE_LOCALES) {
			const old = userSettings.getCustomRecipeSources(locale);
			if (!old.length) continue;
			const kept = [];
			for (const source of old) {
				const response = await fetch('/api/recipe-sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...source, locale }) }).catch(() => null);
				// Saved, already there, or not valid any more: done with it. Otherwise keep it for the next visit.
				if (!response || response.status >= 500) kept.push(source);
			}
			userSettings.setCustomRecipeSources(locale, kept);
		}
	}
	async function addOwnSource(source: RecipeSourceInput): Promise<string | null> {
		try {
			const response = await fetch('/api/recipe-sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(source) });
			const body = await response.json().catch(() => null);
			if (response.ok) { ownSources = [...ownSources, body]; return null; }
			return body?.error === 'recipe_source_exists' ? t.recipe_sources_exists : body?.error === 'recipe_source_limit' ? t.recipe_sources_limit
				: body?.field === 'url' ? t.recipe_sources_invalid_url : body?.field === 'name' ? t.recipe_sources_invalid_name : t.recipe_sources_save_failed;
		} catch {
			return t.recipe_sources_save_failed;
		}
	}
	async function removeOwnSource(source: OwnRecipeSource) {
		const response = await fetch(`/api/recipe-sources/${encodeURIComponent(source.id)}`, { method: 'DELETE' }).catch(() => null);
		if (response && (response.ok || response.status === 404)) ownSources = ownSources.filter(item => item.id !== source.id);
	}
	async function checkOwnSource(target: string): Promise<SourceCheck> {
		try {
			const response = await fetch('/api/recipe-sources/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: target }) });
			if (response.status === 429) return { result: 'busy' };
			return response.ok ? await response.json() : { result: 'failed' };
		} catch {
			return { result: 'failed' };
		}
	}
	onMount(() => { void moveSettingsSources().then(loadOwnSources); });

	function translateImportError(code: string): string {
		const map: Record<string, () => string> = {
			NO_RECIPE_FOUND: () => t.recipe_import_no_recipe,
			PAGE_LOAD_FAILED: () => t.recipe_import_page_load_failed,
			INVALID_URL: () => t.recipe_import_invalid_url,
		};
		return map[code]?.() ?? t.recipe_import_failed;
	}

	async function importUrl() {
		const trimmed = url.trim();
		if (!trimmed) return;
		loading = true;
		error = '';
		parsed = null;
		category = { categoryId: null };
		try {
			const res = await fetch('/api/recipes/import', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ url: trimmed })
			});
			const data = await res.json().catch(() => ({ error: 'IMPORT_FAILED' }));
			if (!res.ok) {
				error = translateImportError(data.error);
			} else {
				parsed = data;
			}
		} catch {
			error = t.recipe_import_connection_error;
		}
		loading = false;
	}

	// Local import: a saved HTML page or pasted text, read on the server without any request.
	let mode = $state<'url' | 'file' | 'text'>('url');
	let pastedText = $state('');
	let fileInput = $state<HTMLInputElement | null>(null);

	function localImportError(code: string | undefined): string {
		return code === 'NO_RECIPE_FOUND' ? t.recipe_import_local_no_recipe
			: code === 'FILE_TOO_LARGE' || code === 'TEXT_TOO_LONG' ? t.recipe_import_local_too_large
			: code === 'UNSUPPORTED_FILE' ? t.recipe_import_local_unsupported
			: t.recipe_import_failed;
	}

	async function importLocal(body: FormData) {
		loading = true;
		error = '';
		parsed = null;
		category = { categoryId: null };
		try {
			const res = await fetch('/api/recipes/import/local', { method: 'POST', body });
			const data = await res.json().catch(() => ({ error: 'IMPORT_FAILED' }));
			if (res.ok) parsed = data;
			else error = localImportError(data.error);
		} catch {
			error = t.recipe_import_connection_error;
		}
		loading = false;
	}

	async function onRecipeFile(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		if (file.size > 2 * 1024 * 1024) { error = t.recipe_import_local_too_large; return; }
		const form = new FormData();
		form.set('file', file);
		await importLocal(form);
	}

	async function importText() {
		if (!pastedText.trim()) return;
		const form = new FormData();
		form.set('text', pastedText);
		await importLocal(form);
	}

	async function saveRecipe() {
		if (!parsed || saving || !categoryValid) return;
		saving = true;
		try {
			const res = await fetch('/api/recipes', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...parsed, category })
			});
			if (res.ok) {
				const data = await res.json();
				goto(`/rezepte/${data.id}`);
			} else {
				const body = await res.json().catch(() => ({}));
				error = recipeCategoryErrorMessage(body.code) ?? t.recipe_import_save_failed;
				saving = false;
			}
		} catch {
			error = t.recipe_import_save_network_error;
			saving = false;
		}
	}

	// Handle PWA Share Target: ?url=https://...
	onMount(() => {
		const sharedUrl = page.url.searchParams.get('url');
		if (sharedUrl) {
			url = sharedUrl;
			importUrl();
		}
	});

	async function pasteFromClipboard() {
		try {
			const text = await navigator.clipboard.readText();
			if (text.startsWith('http')) url = text.trim();
		} catch {}
	}
</script>

<RecipeFormViewport bottomAligned>

	<!-- Bottom sheet card -->
	<div class="rounded-t-3xl flex flex-col"
	     style="background-color: var(--color-surface-card); max-height: 92%; padding-bottom: max(var(--recipe-form-bottom-inset), 1.5rem)">

		<!-- Drag handle + header -->
		<div class="flex-shrink-0 pt-3 px-6 pb-3">
			<div class="w-10 h-1 rounded-full mx-auto mb-2" style="background-color: var(--color-outline-variant)"></div>
			<div class="flex items-center justify-between">
				<h2 class="text-lg font-bold" style="color: var(--color-on-surface)">{t.recipe_import_title}</h2>
				<button
					onclick={() => goto('/rezepte')}
					class="w-8 h-8 rounded-full flex items-center justify-center active:opacity-60 transition-opacity"
					style="background-color: var(--color-surface-container)"
					aria-label={t.close}
				>
					<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--color-on-surface-variant)" stroke-width="2.5" stroke-linecap="round">
						<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
					</svg>
				</button>
			</div>
		</div>

		<!-- Scrollable content -->
		<div class="flex-1 min-h-0 overflow-y-auto px-6 flex flex-col gap-3 pb-2">

			<!-- Preview (erscheint nach erfolgreichem Import) -->
			{#if parsed}
				<div class="rounded-2xl overflow-hidden" style="background-color: var(--bubble-container-bg); border: 1px solid var(--bubble-container-border)">
					{#if parsed.imageUrl}
						<img src={parsed.imageUrl} alt={parsed.title} class="w-full h-40 object-cover" />
					{/if}
					<div class="p-4 inset-row-divider">
						<h2 class="text-base font-bold mb-2" style="color: var(--color-on-surface)">{parsed.title}</h2>
						{#if parsed.description}
							<p class="text-sm mb-3 line-clamp-2" style="color: var(--color-on-surface-variant)">{parsed.description}</p>
						{/if}
						<div class="flex gap-2 flex-wrap">
							<div class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl"
							     style="background-color: var(--color-surface-card)">
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--color-primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
									<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/>
								</svg>
								<span class="text-xs font-medium" style="color: var(--color-on-surface)">{parsed.ingredients.length} {t.recipe_ingredients}</span>
							</div>
							<div class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl"
							     style="background-color: var(--color-surface-card)">
								<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--color-primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
									<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
								</svg>
								<span class="text-xs font-medium" style="color: var(--color-on-surface)">{parsed.steps.length} {t.recipe_instructions}</span>
							</div>
							{#if (parsed.prepTime ?? 0) + (parsed.cookTime ?? 0) > 0}
								<div class="flex items-center gap-1.5 px-3 py-1.5 rounded-xl"
								     style="background-color: var(--color-surface-card)">
									<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--color-primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
										<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
									</svg>
									<span class="text-xs font-medium" style="color: var(--color-on-surface)">{(parsed.prepTime ?? 0) + (parsed.cookTime ?? 0)} {t.recipe_minutes}</span>
								</div>
							{/if}
						</div>
					</div>
					<RecipeCategoryPicker bind:value={category} />
				</div>
			{/if}

			<!-- Recipe sites as plain links (nothing is fetched from them in the background). -->
			{#if !parsed && !loading}
				<RecipeSourcesPanel own={ownSources} onAdd={addOwnSource} onRemove={removeOwnSource} onCheck={checkOwnSource} />
			{/if}

			<!-- Error -->
			{#if error}
				<div class="px-4 py-3 rounded-xl flex items-start gap-3"
				     style="background-color: color-mix(in srgb, var(--color-error) 12%, var(--color-surface-container))">
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--color-error)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="flex-shrink-0 mt-0.5">
						<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>
					</svg>
					<p class="text-sm" style="color: var(--color-error)">{error}</p>
				</div>
			{/if}

			<!-- How to import: a web address, a saved HTML page or pasted text -->
			{#if !parsed}
				<div class="flex gap-1.5" role="tablist" aria-label={t.recipe_import_mode}>
					{#each [['url', t.recipe_import_mode_url], ['file', t.recipe_import_mode_file], ['text', t.recipe_import_mode_text]] as [value, label] (value)}
						<button type="button" role="tab" aria-selected={mode === value} onclick={() => { mode = value as typeof mode; error = ''; }}
							class="flex-1 py-2 rounded-xl text-xs font-semibold"
							style="background-color: {mode === value ? 'var(--color-primary)' : 'var(--color-surface-container)'}; color: {mode === value ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)'}">{label}</button>
					{/each}
				</div>
			{/if}
			<input bind:this={fileInput} type="file" class="hidden" accept=".html,.htm,.txt,text/html,text/plain" onchange={onRecipeFile} aria-label={t.recipe_import_mode_file} />
			{#if !parsed && mode === 'file'}
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.recipe_import_file_hint}</p>
			{:else if !parsed && mode === 'text'}
				<label class="sr-only" for="recipe-text">{t.recipe_import_mode_text}</label>
				<textarea id="recipe-text" bind:value={pastedText} maxlength="100000" rows="9" placeholder={t.recipe_import_text_placeholder}
					class="w-full rounded-2xl px-4 py-3 text-sm outline-none resize-y" style="background-color: var(--color-surface-container); color: var(--color-on-surface)"></textarea>
				<p class="text-xs" style="color: var(--color-on-surface-variant)">{t.recipe_import_text_hint}</p>
			{/if}

			<!-- URL input -->
			{#if mode === 'url'}
			<div class="flex gap-2">
				<div class="flex-1 flex items-center px-4 rounded-2xl"
				     style="background-color: var(--color-surface-container); height: 44px">
					<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--color-outline)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="flex-shrink-0 mr-2">
						<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
					</svg>
					<input
						type="url"
						placeholder="https://www.chefkoch.de/…"
						bind:value={url}
						onkeydown={(e) => e.key === 'Enter' && importUrl()}
						class="flex-1 bg-transparent outline-none truncate"
						style="color: var(--color-on-surface); font-size: 16px"
					/>
					{#if url}
						<button onclick={() => url = ''} class="ml-1 active:opacity-60" aria-label={t.a11y_clear_url}>
							<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--color-outline)" stroke-width="2" stroke-linecap="round">
								<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
							</svg>
						</button>
					{/if}
				</div>
				<button
					onclick={pasteFromClipboard}
					class="px-4 rounded-2xl text-xs font-semibold active:opacity-70 transition-opacity"
					style="background-color: var(--color-surface-container); color: var(--color-on-surface-variant); height: 44px"
				>{t.recipe_import_paste}</button>
			</div>
			{/if}

		</div>

		<!-- Action button (fixed at bottom of sheet) -->
		<div class="flex-shrink-0 px-6 pt-3">
			{#if parsed}
				<button
					onclick={saveRecipe}
					disabled={saving || !categoryValid}
					class="w-full py-3 rounded-2xl font-semibold text-sm disabled:opacity-40 active:opacity-70 transition-opacity"
					style="background-color: var(--color-primary); color: var(--color-on-primary)"
				>
					{saving ? t.recipe_saving : t.recipe_save}
				</button>
			{:else}
				<button
					onclick={() => mode === 'url' ? importUrl() : mode === 'text' ? importText() : fileInput?.click()}
					disabled={(mode === 'url' ? !url.trim() : mode === 'text' ? !pastedText.trim() : false) || loading}
					class="w-full py-3 rounded-2xl font-semibold text-sm disabled:opacity-40 active:opacity-70 transition-opacity"
					style="background-color: var(--color-primary); color: var(--color-on-primary)"
				>
					{#if loading}
						<div class="flex items-center justify-center gap-2">
							<div class="w-4 h-4 rounded-full border-2 animate-spin" style="border-color: var(--color-on-primary); border-top-color: transparent"></div>
							{t.recipe_import_loading}
						</div>
					{:else}
						{mode === 'file' ? t.recipe_import_file_button : mode === 'text' ? t.recipe_import_text_button : t.recipe_import_button}
					{/if}
				</button>
			{/if}
		</div>

	</div>
</RecipeFormViewport>
