import * as m from '#lib/paraglide/messages';
import { getLocale, setLocale, type Locale } from '#lib/paraglide/runtime';
import { browser } from '$app/env';
import { userSettings, initUserSettings, onUserSettingsApplied } from '#lib/userSettings.svelte';
import type { UserSettings } from '#lib/userSettingsTypes';
import { hasExplicitUserLanguage } from '#lib/userSettingsSync';
import { languageFromBrowserLanguage } from '#lib/language';
import { polishPlural } from '#lib/plurals';

let _lang = $state<Locale>('en');
let initializedUserId: string | null | undefined;
let initializationToken = 0;

if (browser) {
	onUserSettingsApplied((settings) => {
		const lang = settings.lang ?? 'en';
		setLocale(lang, { reload: false });
		_lang = lang;
		document.documentElement.lang = lang;
		try { localStorage.setItem('groly_ui_lang', lang); } catch { /* Storage may be unavailable. */ }
	});
}

export function currentLang(): Locale {
	return browser ? _lang : getLocale();
}

export function setLang(lang: Locale) {
	setLocale(lang, { reload: false });
	_lang = lang;
	if (browser) {
		document.documentElement.lang = lang;
		try { localStorage.setItem('groly_ui_lang', lang); } catch { /* Storage may be unavailable. */ }
	}
	userSettings.lang = lang;
}

// Explicit locale for pages rendered before a user has signed in. A server
// request must not change Paraglide's process-wide language tag.
export function localizedMessages(lang: Locale): Record<NoArgMessages, string> {
	return new Proxy({} as Record<NoArgMessages, string>, {
		get(_target, key: string | symbol): string {
			if (typeof key !== 'string') return '';
			const fn = (m as Record<string, unknown>)[key];
			return typeof fn === 'function'
				? (fn as (params: {}, options: { locale: Locale }) => string)({}, { locale: lang })
				: '';
		}
	});
}

export async function initLanguage(
	userId: string | null,
	serverSettings: UserSettings = {},
	settingsRevision = 0,
	anonymousLang: Locale = 'en'
) {
	if (!browser) return;
	if (initializedUserId === userId) return;
	initializedUserId = userId;
	const token = ++initializationToken;
	// The layout supplies the raw stored JSON. Capture this before the settings
	// sync fills in defaults, otherwise the default `de` looks like a saved choice.
	const hasSavedLanguage = hasExplicitUserLanguage(serverSettings);
	// Load the user-scoped offline cache first, then reconcile with the server.
	const effectiveSettings = await initUserSettings(userId, serverSettings, settingsRevision);
	if (token !== initializationToken) return;
	if (userId) {
		const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (timeZone && effectiveSettings?.timeZone !== timeZone) userSettings.timeZone = timeZone;
	}
	const lang = userId ? userSettings.lang : anonymousLang;
	setLocale(lang, { reload: false });
	_lang = lang;
	document.documentElement.lang = lang;
	try { localStorage.setItem('groly_ui_lang', lang); } catch { /* Storage may be unavailable. */ }
	// If no explicit language preference was saved, detect from browser
	if (userId && !hasSavedLanguage) {
		setLang(languageFromBrowserLanguage(navigator.language));
	}
}

// Reactive translation proxy — each access reads _lang, creating a reactive dependency
// in any Svelte 5 reactive context (component render, $derived, $effect). Typed against
// the paraglide messages module so typos in `t.foo_bar` are still flagged by TypeScript.
type NoArgMessages = {
	[K in keyof typeof m]: typeof m[K] extends () => string ? K : never;
}[keyof typeof m];

export const t = new Proxy({} as Record<NoArgMessages, string>, {
	get(_target, key: string | symbol): string {
		void _lang; // register reactive dependency
		if (typeof key !== 'string') return '';
		const fn = (m as Record<string, unknown>)[key];
		return typeof fn === 'function' ? (fn as (inputs: {}, options: { locale: Locale }) => string)({}, { locale: currentLang() }) : '';
	}
});

// Parametric helpers with inline plural logic (Paraglide doesn't support ICU plural syntax)

export function lists_active(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `${count} liste${count === 1 ? ' active' : 's actives'}`;
	if (currentLang() === 'en') return `${count} active ${count === 1 ? 'list' : 'lists'}`;
	if (currentLang() === 'pl') return `${count} ${polishPlural(count) === 'one' ? 'aktywna lista' : polishPlural(count) === 'few' ? 'aktywne listy' : 'aktywnych list'}`;
	return `${count} aktive ${count === 1 ? 'Liste' : 'Listen'}`;
}
export function list_items_open(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `${count} article${count === 1 ? '' : 's'}`;
	if (currentLang() === 'en') return `${count} ${count === 1 ? 'item' : 'items'}`;
	if (currentLang() === 'pl') return `${count} ${polishPlural(count) === 'one' ? 'pozycja' : polishPlural(count) === 'few' ? 'pozycje' : 'pozycji'}`;
	return `${count} ${count === 1 ? 'Artikel' : 'Artikel'}`;
}
export function shoppingImportAvailable(count: number): string {
	void _lang;
	return m.shopping_import_shared_available({ count }, { locale: currentLang() });
}
export function shoppingImportDone(created: number, matched: number): string {
	void _lang;
	return m.shopping_import_shared_done({ created, matched }, { locale: currentLang() });
}
export function shoppingCartPriced(count: number): string {
	void _lang;
	return m.shopping_cart_priced({ count }, { locale: currentLang() });
}
export function shoppingCartWithoutPrice(count: number): string {
	void _lang;
	return m.shopping_cart_without_price({ count }, { locale: currentLang() });
}
export function shoppingCartUnknownQuantity(count: number): string {
	void _lang;
	return m.shopping_cart_unknown_quantity({ count }, { locale: currentLang() });
}
export function shoppingScannedProductName(code: string): string {
	void _lang;
	return m.shopping_scanned_product_name({ code }, { locale: currentLang() });
}
export function shoppingProductDeleteConfirm(name: string): string {
	void _lang;
	return m.shopping_product_delete_confirm({ name }, { locale: currentLang() });
}
export function shoppingReceiptSaved(count: number): string {
	void _lang;
	return m.shopping_receipt_saved({ count }, { locale: currentLang() });
}
export function recipeLimitReached(limit: number): string {
	void _lang;
	return m.recipe_limit_reached({ limit }, { locale: currentLang() });
}
export function items_checked_count(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `${count} article${count === 1 ? ' terminé' : 's terminés'}`;
	if (currentLang() === 'en') return `${count} completed ${count === 1 ? 'item' : 'items'}`;
	if (currentLang() === 'pl') return `Ukończono ${count} ${polishPlural(count) === 'one' ? 'pozycję' : polishPlural(count) === 'few' ? 'pozycje' : 'pozycji'}`;
	return `${count} erledigte ${count === 1 ? 'Element' : 'Elemente'}`;
}
export function sync_pending(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `${count} synchronisation${count === 1 ? ' en attente' : 's en attente'}`;
	if (currentLang() === 'en') return `${count} pending sync`;
	if (currentLang() === 'pl') return `${count} ${polishPlural(count) === 'one' ? 'oczekująca synchronizacja' : polishPlural(count) === 'few' ? 'oczekujące synchronizacje' : 'oczekujących synchronizacji'}`;
	return `${count} Sync offen`;
}
export function reminders_deactivated_for(name: string): string {
	void _lang;
	if (currentLang() === 'fr') return `Les rappels pour « ${name} » ont été désactivés`;
	if (currentLang() === 'en') return `Reminders for "${name}" have been deactivated`;
	if (currentLang() === 'pl') return `Przypomnienia dla „${name}” zostały wyłączone`;
	return `Erinnerungen für „${name}” wurden deaktiviert`;
}

export function nutrients_show_more(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `Afficher ${count} de plus`;
	if (currentLang() === 'en') return `Show ${count} more`;
	if (currentLang() === 'pl') return `Pokaż jeszcze ${count}`;
	return `${count} weitere anzeigen`;
}

export function nutrition_kcal_remaining(kcal: string): string {
	void _lang;
	if (currentLang() === 'fr') return `Il reste ${kcal} kcal`;
	if (currentLang() === 'en') return `${kcal} kcal remaining`;
	if (currentLang() === 'pl') return `Pozostało ${kcal} kcal`;
	return `Noch ${kcal} kcal frei`;
}

export function nutrition_kcal_over(kcal: string): string {
	void _lang;
	if (currentLang() === 'fr') return `${kcal} kcal au-dessus de l’objectif`;
	if (currentLang() === 'en') return `${kcal} kcal over goal`;
	if (currentLang() === 'pl') return `Przekroczono cel o ${kcal} kcal`;
	return `${kcal} kcal über dem Ziel`;
}

export function nutrition_of_goal(goal: string): string {
	void _lang;
	return currentLang() === 'fr' ? `sur ${goal}` : currentLang() === 'en' ? `of ${goal}` : currentLang() === 'pl' ? `z ${goal}` : `von ${goal}`;
}

export function nutrition_nutrients_per_100(unit: string): string {
	void _lang;
	return currentLang() === 'fr' ? `Valeurs nutritionnelles pour 100 ${unit}` : currentLang() === 'en' ? `Nutrients per 100 ${unit}` : currentLang() === 'pl' ? `Składniki odżywcze na 100 ${unit}` : `Nährwerte pro 100 ${unit}`;
}

export function nutrition_meals_count(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return `${count} repas`;
	if (currentLang() === 'en') return count === 1 ? '1 meal' : `${count} meals`;
	if (currentLang() === 'pl') return `${count} ${polishPlural(count) === 'one' ? 'posiłek' : polishPlural(count) === 'few' ? 'posiłki' : 'posiłków'}`;
	return count === 1 ? '1 Mahlzeit' : `${count} Mahlzeiten`;
}

export function today_reminders_label(count: number): string {
	void _lang;
	if (currentLang() === 'fr') return count === 0 ? 'Tout est terminé' : `${count} élément${count === 1 ? ' ouvert' : 's ouverts'}`;
	if (currentLang() === 'en') return count === 0 ? 'All done' : count === 1 ? '1 open' : `${count} open`;
	if (currentLang() === 'pl') return count === 0 ? 'Wszystko gotowe' : `${count} ${polishPlural(count) === 'one' ? 'otwarta pozycja' : polishPlural(count) === 'few' ? 'otwarte pozycje' : 'otwartych pozycji'}`;
	return count === 0 ? 'Alles erledigt' : count === 1 ? '1 offen' : `${count} offen`;
}

export function recipeShoppingAddLabel(count: number): string {
	void _lang;
	return count === 1 ? t.recipe_shopping_add_one : m.recipe_shopping_add_many({ count }, { locale: currentLang() });
}

export function checklistDeleteLabel(count: number): string {
	return count === 1 ? t.checklist_delete_one : m.checklist_delete_many({ count }, { locale: currentLang() });
}

export function checklistProgress(done: number, total: number): string {
	return m.checklist_progress({ done, total }, { locale: currentLang() });
}

export function shoppingBaseName(name: string, language: string): string {
	void _lang;
	return m.shopping_names_base_name({ name, language }, { locale: currentLang() });
}

export function shoppingScanSimilar(date: string, store: string, total: string): string {
	void _lang;
	return m.shopping_scan_similar_warning({ date, store, total }, { locale: currentLang() });
}

export function shoppingScanCurrencyOther(currency: string): string {
	void _lang;
	return m.shopping_scan_currency_other({ currency }, { locale: currentLang() });
}

export function shoppingScanPaid(amount: string): string {
	void _lang;
	return m.shopping_scan_paid({ amount }, { locale: currentLang() });
}

export function shoppingScanItemsTotal(total: string): string {
	void _lang;
	return m.shopping_scan_items_total({ total }, { locale: currentLang() });
}

export function shoppingScanSuggest(name: string): string {
	void _lang;
	return m.shopping_scan_suggest({ name }, { locale: currentLang() });
}

export function shoppingScanGateTotal(amount: string): string {
	void _lang;
	return m.shopping_scan_gate_total({ amount }, { locale: currentLang() });
}
export function shoppingScanGateCount(printed: number, read: number): string {
	void _lang;
	return m.shopping_scan_gate_count({ printed: String(printed), read: String(read) }, { locale: currentLang() });
}
export function shoppingScanPrintedTotal(total: string): string {
	void _lang;
	return m.shopping_scan_printed_total({ total }, { locale: currentLang() });
}

export function shoppingPreviewAddOne(name: string): string {
	void _lang;
	return m.shopping_preview_add_one({ name }, { locale: currentLang() });
}

export function shoppingPreviewSkip(name: string): string {
	void _lang;
	return m.shopping_preview_skip({ name }, { locale: currentLang() });
}

export function shoppingCatalogUseExisting(name: string): string {
	void _lang;
	return m.shopping_catalog_use_existing({ name }, { locale: currentLang() });
}

export function shoppingCatalogCreateNew(name: string): string {
	void _lang;
	return m.shopping_catalog_create_new({ name }, { locale: currentLang() });
}

export function shoppingCartUnitMismatch(count: number): string {
	void _lang;
	return m.shopping_cart_unit_mismatch({ count }, { locale: currentLang() });
}

export function shoppingCartStale(count: number): string {
	void _lang;
	return m.shopping_cart_stale({ count }, { locale: currentLang() });
}

export function shoppingEstimateStale(months: number): string {
	void _lang;
	return m.shopping_estimate_stale({ months }, { locale: currentLang() });
}

export function shoppingStoreCoverage(priced: number, total: number): string {
	void _lang;
	return m.shopping_store_coverage({ priced, total }, { locale: currentLang() });
}

export function shoppingStoreMissing(names: string): string {
	void _lang;
	return m.shopping_store_missing({ names }, { locale: currentLang() });
}

export function shoppingScanDeposit(amount: string): string {
	void _lang;
	return m.shopping_scan_deposit({ amount }, { locale: currentLang() });
}

export function shoppingBatchProgress(done: number, total: number): string {
	void _lang;
	return m.shopping_batch_progress({ done: String(done), total: String(total) }, { locale: currentLang() });
}

export function shoppingBatchReport(imported: number, duplicates: number, review: number, failed: number): string {
	void _lang;
	return m.shopping_batch_report({ imported: String(imported), duplicates: String(duplicates), review: String(review), failed: String(failed) }, { locale: currentLang() });
}

export function shoppingBatchImportedItems(count: number): string {
	void _lang;
	return m.shopping_batch_imported_items({ count: String(count) }, { locale: currentLang() });
}

export function shoppingBatchTooMany(max: number): string {
	void _lang;
	return m.shopping_batch_too_many({ max: String(max) }, { locale: currentLang() });
}

export function shoppingPortabilityRows(rows: number, columns: number): string {
	void _lang;
	return m.shopping_portability_rows({ rows: String(rows), columns: String(columns) }, { locale: currentLang() });
}

export function shoppingPortabilityTruncated(max: number): string {
	void _lang;
	return m.shopping_portability_truncated({ max: String(max) }, { locale: currentLang() });
}

export function shoppingPortabilityMissing(fields: string): string {
	void _lang;
	return m.shopping_portability_missing({ fields }, { locale: currentLang() });
}

export function shoppingPortabilitySummary(receipts: number, items: number, duplicates: number, skipped: number): string {
	void _lang;
	return m.shopping_portability_summary({ receipts: String(receipts), items: String(items), duplicates: String(duplicates), skipped: String(skipped) }, { locale: currentLang() });
}

export function shoppingPortabilitySkippedRow(row: number, reason: string): string {
	void _lang;
	return m.shopping_portability_skipped_row({ row: String(row), reason }, { locale: currentLang() });
}

export function shoppingPortabilityMore(count: number): string {
	void _lang;
	return m.shopping_portability_more({ count: String(count) }, { locale: currentLang() });
}

export function shoppingPortabilitySave(count: number): string {
	void _lang;
	return m.shopping_portability_save({ count: String(count) }, { locale: currentLang() });
}

export function shoppingPortabilitySaving(done: number, total: number): string {
	void _lang;
	return m.shopping_portability_saving({ done: String(done), total: String(total) }, { locale: currentLang() });
}

export function shoppingPortabilityReport(saved: number, duplicates: number, failed: number): string {
	void _lang;
	return m.shopping_portability_report({ saved: String(saved), duplicates: String(duplicates), failed: String(failed) }, { locale: currentLang() });
}

export function recipeSourcesDelete(name: string): string {
	void _lang;
	return m.recipe_sources_delete({ name }, { locale: currentLang() });
}

export function recipeSourcesCheckRecipe(title: string): string {
	void _lang;
	return m.recipe_sources_check_recipe({ title }, { locale: currentLang() });
}

export function mealPlanPreviewAdd(count: number): string {
	void _lang;
	return m.meal_plan_preview_add({ count }, { locale: currentLang() });
}

export function recipeCostPerServing(amount: string): string {
	void _lang;
	return m.recipe_cost_per_serving({ amount }, { locale: currentLang() });
}

export function recipeCostPartial(count: number): string {
	void _lang;
	return m.recipe_cost_partial({ count }, { locale: currentLang() });
}

// ── Receipt reading engines (admin panel) ───────────────────────────────────
export function receiptEngineMemoryTooSmall(available: string, needed: string): string {
	void _lang;
	return m.receipt_engine_memory_too_small({ available, needed }, { locale: currentLang() });
}
export function receiptEngineKeySaved(mask: string): string {
	void _lang;
	return m.receipt_engine_key_saved({ mask }, { locale: currentLang() });
}
export function receiptEngineUsage(used: number, limit: number | null): string {
	void _lang;
	return limit === null
		? m.receipt_engine_usage_unlimited({ used: String(used) }, { locale: currentLang() })
		: m.receipt_engine_usage({ used: String(used), limit: String(limit) }, { locale: currentLang() });
}
export function receiptEngineTestResult(seconds: string, matched: number, expected: number): string {
	void _lang;
	return m.receipt_engine_test_result({ seconds, matched: String(matched), expected: String(expected) }, { locale: currentLang() });
}
export function receiptEngineErrorGeneric(code: string): string {
	void _lang;
	return m.receipt_engine_error_generic({ code }, { locale: currentLang() });
}
export function receiptEngineModelDownloading(done: string, total: string): string {
	void _lang;
	return m.receipt_engine_model_downloading({ done, total }, { locale: currentLang() });
}
export function receiptEngineModelInfo(size: string, ram: string, license: string): string {
	void _lang;
	return m.receipt_engine_model_info({ size, ram, license }, { locale: currentLang() });
}
export function receiptEngineModelFailed(code: string): string {
	void _lang;
	return m.receipt_engine_model_failed({ code }, { locale: currentLang() });
}
export function receiptEngineModelFree(size: string): string {
	void _lang;
	return m.receipt_engine_model_free({ size }, { locale: currentLang() });
}
export function receiptEngineModelDeleteConfirm(name: string): string {
	void _lang;
	return m.receipt_engine_model_delete_confirm({ name }, { locale: currentLang() });
}
export function shoppingScanExternalNotice(provider: string): string {
	void _lang;
	return m.shopping_scan_external_notice({ provider }, { locale: currentLang() });
}
export function shoppingScanLineMath(quantity: string, price: string, amount: string): string {
	void _lang;
	return m.shopping_scan_line_math({ quantity, price, amount }, { locale: currentLang() });
}
export function shoppingScanItemsCount(lines: number, pieces: number): string {
	void _lang;
	return m.shopping_scan_items_count({ lines: String(lines), pieces: String(pieces) }, { locale: currentLang() });
}
export function receiptEngineProgressElapsed(elapsed: string): string {
	void _lang;
	return m.receipt_engine_progress_elapsed({ elapsed }, { locale: currentLang() });
}
export function receiptEngineProgressItems(count: number): string {
	void _lang;
	return m.receipt_engine_progress_items({ count: String(count) }, { locale: currentLang() });
}
export function receiptEngineThreadsHint(count: number): string {
	void _lang;
	return m.receipt_engine_threads_hint({ count: String(count) }, { locale: currentLang() });
}
export function shoppingScanEngineWorse(items: number, difference: string, ocrItems: number, ocrDifference: string): string {
	void _lang;
	return m.shopping_scan_engine_worse({ items: String(items), difference, ocrItems: String(ocrItems), ocrDifference }, { locale: currentLang() });
}
export function shoppingScanSimilarMatched(fields: string): string {
	void _lang;
	return m.shopping_scan_similar_matched({ fields }, { locale: currentLang() });
}
export function shoppingCatalogReviewFilled(count: number): string {
	void _lang;
	return m.shopping_catalog_review_filled({ count: String(count) }, { locale: currentLang() });
}
export function shoppingScanSavedAs(name: string): string {
	void _lang;
	return m.shopping_scan_saved_as({ name }, { locale: currentLang() });
}
export function shoppingCatalogReviewCategorized(count: number): string {
	void _lang;
	return m.shopping_catalog_review_categorized({ count: String(count) }, { locale: currentLang() });
}
export function shoppingCategoryConflict(product: string, current: string, proposed: string): string {
	void _lang;
	return m.shopping_category_conflict({ product, current, proposed }, { locale: currentLang() });
}
export function shoppingMergeAllSure(count: number): string {
	void _lang;
	return m.shopping_merge_all_sure({ count: String(count) }, { locale: currentLang() });
}
export function shoppingMergeAllSureConfirm(count: number): string {
	void _lang;
	return m.shopping_merge_all_sure_confirm({ count: String(count) }, { locale: currentLang() });
}
export function shoppingMergeAllSureDone(merged: number, skipped: number): string {
	void _lang;
	return m.shopping_merge_all_sure_done({ merged: String(merged), skipped: String(skipped) }, { locale: currentLang() });
}
export function shoppingMergeSelectProduct(product: string): string {
	void _lang;
	return m.shopping_merge_select_product({ product }, { locale: currentLang() });
}
export function shoppingMergeSelected(count: number): string {
	void _lang;
	return m.shopping_merge_selected({ count: String(count) }, { locale: currentLang() });
}
export function shoppingMergeSelectedConfirm(count: number, target: string): string {
	void _lang;
	return m.shopping_merge_selected_confirm({ count: String(count), target }, { locale: currentLang() });
}
export function shoppingMergeSelectedDone(count: number): string {
	void _lang;
	return m.shopping_merge_selected_done({ count: String(count) }, { locale: currentLang() });
}
export function shoppingNamesFillResult(count: number, remaining: number): string {
	void _lang;
	return m.shopping_names_fill_result({ count: String(count), remaining: String(remaining) }, { locale: currentLang() });
}
