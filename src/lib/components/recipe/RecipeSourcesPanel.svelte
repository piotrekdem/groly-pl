<script lang="ts">
	// Recipe sites as plain links, filtered by language (the app language first).
	// Nothing is fetched from these sites; a recipe is imported only from an address
	// the person pastes. Their own sites can be added with "+" and removed.
	import { t, currentLang, recipeSourcesDelete, recipeSourcesCheckRecipe } from '#lib/i18n.svelte';
	import {
		RECIPE_SOURCE_LOCALES, recipeSourceHost, recipeSourceLocale, recommendedRecipeSources, validateRecipeSource,
		type RecipeSourceInput, type RecipeSourceLocale, type RecipeSourceProblem
	} from '#lib/recipeSources';

	export type OwnRecipeSource = { id: string; name: string; url: string; locale: RecipeSourceLocale };

	export type SourceCheck = { result: 'recipe'; title: string } | { result: 'page' | 'unreachable' | 'blocked' | 'busy' | 'failed' };

	let { own, onAdd, onRemove, onCheck }: {
		own: OwnRecipeSource[];
		/** Saves a new site; returns an error text, or null when it was added. */
		onAdd: (source: RecipeSourceInput) => Promise<string | null>;
		onRemove: (source: OwnRecipeSource) => Promise<void>;
		/** Fetches the page once through the server's public-address guard. */
		onCheck: (url: string) => Promise<SourceCheck>;
	} = $props();

	const appLocale = $derived(recipeSourceLocale(currentLang()));
	let filter = $state<RecipeSourceLocale | 'all' | null>(null);
	const active = $derived(filter ?? appLocale);
	const recommended = $derived(recommendedRecipeSources(active, currentLang()));
	const mine = $derived(active === 'all' ? own : own.filter(source => source.locale === active));

	let adding = $state(false);
	let name = $state('');
	let url = $state('');
	let locale = $state<RecipeSourceLocale | null>(null);
	let error = $state('');
	let saving = $state(false);
	let checking = $state(false);
	let check = $state<SourceCheck | null>(null);
	const checkText = (value: SourceCheck) => value.result === 'recipe' ? recipeSourcesCheckRecipe(value.title)
		: value.result === 'page' ? t.recipe_sources_check_page : value.result === 'blocked' ? t.recipe_sources_check_blocked
		: value.result === 'busy' ? t.recipe_sources_check_busy : t.recipe_sources_check_unreachable;

	async function checkPage() {
		const checked = validateRecipeSource({ name: name || '-', url, locale: locale ?? appLocale });
		if (!checked.ok) { error = problemText(checked.field); return; }
		error = '';
		checking = true;
		check = await onCheck(checked.value.url);
		checking = false;
	}

	const localeLabel = (value: RecipeSourceLocale) => ({ pl: t.recipe_sources_lang_pl, fr: t.recipe_sources_lang_fr, en: t.recipe_sources_lang_en, de: t.recipe_sources_lang_de })[value];
	const problemText = (field: RecipeSourceProblem) => field === 'name' ? t.recipe_sources_invalid_name : field === 'url' ? t.recipe_sources_invalid_url : t.recipe_sources_invalid_locale;

	function openForm() {
		adding = !adding;
		name = '';
		url = '';
		locale = active === 'all' ? appLocale : active;
		error = '';
		check = null;
	}

	async function add() {
		const checked = validateRecipeSource({ name, url, locale });
		if (!checked.ok) { error = problemText(checked.field); return; }
		saving = true;
		error = (await onAdd(checked.value)) ?? '';
		saving = false;
		if (!error) adding = false;
	}
</script>

<section aria-labelledby="recipe-sources-title">
	<h2 id="recipe-sources-title" class="text-xs font-semibold uppercase tracking-wider mb-1" style="color: var(--color-on-surface-variant)">{t.recipe_sources_title}</h2>
	<p class="text-xs mb-2.5" style="color: var(--color-on-surface-variant)">{t.recipe_sources_hint}</p>
	<div class="flex flex-wrap gap-1.5 mb-3" role="group" aria-label={t.recipe_sources_filter}>
		{#each [...RECIPE_SOURCE_LOCALES, 'all' as const] as option (option)}
			<button type="button" class="px-2.5 py-1 rounded-full text-xs font-medium" aria-pressed={active === option}
				style="background-color: {active === option ? 'var(--color-primary)' : 'var(--color-surface-container)'}; color: {active === option ? 'var(--color-on-primary)' : 'var(--color-on-surface-variant)'}"
				onclick={() => filter = option}>{option === 'all' ? t.recipe_sources_filter_all : localeLabel(option)}</button>
		{/each}
	</div>
	<ul class="flex flex-wrap gap-2">
		{#each recommended as source (source.id)}
			<li><a href={source.url} target="_blank" rel="noopener noreferrer" class="source-chip" title={recipeSourceHost(source.url)}>{source.name}</a></li>
		{/each}
		{#each mine as source (source.id)}
			<li class="flex items-center gap-1" data-own-source>
				<a href={source.url} target="_blank" rel="noopener noreferrer" class="source-chip source-own" title={recipeSourceHost(source.url)}>{source.name}</a>
				<button type="button" onclick={() => onRemove(source)} class="text-xs px-1" aria-label={recipeSourcesDelete(source.name)} style="color: var(--color-outline)">×</button>
			</li>
		{/each}
	</ul>
	<div class="mt-3">
		<button type="button" onclick={openForm} class="text-xs font-semibold flex items-center gap-1" style="color: var(--color-primary)" aria-expanded={adding}>
			<span class="text-base leading-none" aria-hidden="true">＋</span>{t.recipe_sources_add}
		</button>
		{#if adding}
			<div class="mt-2 p-3 rounded-xl flex flex-col gap-2" style="background-color: var(--color-surface-container)">
				<label class="text-xs font-medium" for="recipe-source-name">{t.recipe_sources_name}</label>
				<input id="recipe-source-name" bind:value={name} maxlength="80" class="source-input" />
				<label class="text-xs font-medium" for="recipe-source-url">{t.recipe_sources_url}</label>
				<input id="recipe-source-url" bind:value={url} oninput={() => check = null} type="url" inputmode="url" placeholder="https://example.com/recipes" class="source-input" />
				<div class="flex items-center justify-between gap-2">
					<p class="text-[11px]" style="color: var(--color-on-surface-variant)">{t.recipe_sources_check_hint}</p>
					<button type="button" onclick={checkPage} disabled={checking || !url.trim()} class="shrink-0 text-xs font-semibold disabled:opacity-50" style="color: var(--color-primary)">{checking ? t.recipe_sources_checking : t.recipe_sources_check}</button>
				</div>
				{#if check}<p class="text-xs" role="status" data-check={check.result} style="color: {check.result === 'recipe' ? 'var(--color-primary)' : check.result === 'page' ? 'var(--color-on-surface-variant)' : '#b45309'}">{checkText(check)}</p>{/if}
				<label class="text-xs font-medium" for="recipe-source-locale">{t.recipe_sources_locale}</label>
				<select id="recipe-source-locale" bind:value={locale} class="source-input">
					{#each RECIPE_SOURCE_LOCALES as option (option)}<option value={option}>{localeLabel(option)}</option>{/each}
				</select>
				{#if error}<p class="text-xs" role="alert" style="color: var(--color-error)">{error}</p>{/if}
				<div class="flex justify-end gap-3">
					<button type="button" onclick={() => adding = false} class="text-xs" style="color: var(--color-on-surface-variant)">{t.recipe_sources_cancel}</button>
					<button type="button" onclick={add} disabled={saving} class="text-xs font-semibold disabled:opacity-50" style="color: var(--color-primary)">{saving ? '…' : t.recipe_sources_save}</button>
				</div>
			</div>
		{/if}
	</div>
</section>

<style>
	.source-chip{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;background:var(--color-surface-container);color:var(--color-on-surface-variant);text-decoration:none}
	.source-own{border:1px solid var(--color-outline-variant)}
	.source-input{width:100%;border-radius:10px;padding:8px 12px;font-size:14px;background:var(--color-surface-card);color:var(--color-on-surface);border:1px solid var(--color-outline-variant)}
</style>
