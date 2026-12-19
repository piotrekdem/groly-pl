// Shopping list from the meal plan: the chosen days' recipes, scaled to the planned
// servings, summed per product and unit (kg/g, l/ml, pieces), without entries that
// are already on the list or that the person excluded. The preview stores nothing;
// adding computes the same lines again on the server and writes only the chosen ones.
// Every query is limited to the requester's plan and recipes and to a shopping list
// they may write to.
import { db } from '#lib/db';
import { itemHistory, items, listMembers, lists, mealPlanEntries, recipeIngredientExclusions, recipeIngredients, recipes, users } from '#lib/db/schema';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { generateId, now as dbNow } from '#lib/auth';
import { amountValue, readableQuantity, unitInfo } from '#lib/recipeQuantities';
import { catalogNameKey } from '#lib/shoppingVoiceParser';
import { emitToListMembers } from '#lib/server/userEvents';
import { schedulePushForItemAdded } from '#lib/server/pushDebounce';
import { getCategoryPreferenceMap } from '#lib/server/categoryPreferences';
import { resolveCategoryOverrideForCreate } from '#lib/categoryPreferences';
import { toAddedItemEventPayload } from '#lib/server/itemEventPayload';

export const PLAN_SHOPPING_MAX_DAYS = 31;
export const PLAN_SHOPPING_MAX_SERVINGS = 50;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const LANGS = ['pl', 'fr', 'en', 'de'] as const;
type Lang = typeof LANGS[number];

import type { PlanShoppingDay, PlanShoppingLine, PlanShoppingPreview } from '#lib/mealPlanShoppingTypes';
export type { PlanShoppingDay, PlanShoppingLine, PlanShoppingPreview, PlanShoppingStatus } from '#lib/mealPlanShoppingTypes';

export type PlanShoppingRequest = {
	dates: string[];
	listId?: string | null;
	/** Servings per plan entry for this list only; the plan itself is not changed. */
	servings?: Record<string, number>;
	lang?: string;
};

type Failure = { ok: false; status: number; error: string };

/** Dates, list and servings as sent by the browser, checked. */
export function readPlanShoppingRequest(body: unknown): { ok: true; value: PlanShoppingRequest & { keys?: string[] } } | Failure {
	const input = (body ?? {}) as Record<string, unknown>;
	const dates = Array.isArray(input.dates) ? [...new Set(input.dates)] : null;
	if (!dates || !dates.length || dates.length > PLAN_SHOPPING_MAX_DAYS || dates.some(date => typeof date !== 'string' || !DATE.test(date))) {
		return { ok: false, status: 400, error: 'invalid_dates' };
	}
	if (input.listId != null && typeof input.listId !== 'string') return { ok: false, status: 400, error: 'invalid_list' };
	const servings: Record<string, number> = {};
	if (input.servings != null) {
		if (typeof input.servings !== 'object' || Array.isArray(input.servings)) return { ok: false, status: 400, error: 'invalid_servings' };
		for (const [id, value] of Object.entries(input.servings as Record<string, unknown>)) {
			if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > PLAN_SHOPPING_MAX_SERVINGS) return { ok: false, status: 400, error: 'invalid_servings' };
			servings[id] = value;
		}
	}
	let keys: string[] | undefined;
	if (input.keys !== undefined) {
		if (!Array.isArray(input.keys) || input.keys.some(key => typeof key !== 'string')) return { ok: false, status: 400, error: 'invalid_keys' };
		keys = input.keys as string[];
	}
	return { ok: true, value: { dates: (dates as string[]).sort(), listId: (input.listId as string | null | undefined) ?? null, servings, lang: typeof input.lang === 'string' ? input.lang : undefined, keys } };
}

/** The shopping list, when the person owns it or is an accepted member who may write. */
export function writableShoppingList(userId: string, listId: string): { ok: true; list: typeof lists.$inferSelect } | Failure {
	const list = db.select().from(lists).where(eq(lists.id, listId)).get();
	if (!list || list.kind !== 'shopping') return { ok: false, status: 404, error: 'list_not_found' };
	if (list.ownerId === userId) return { ok: true, list };
	const member = db.select({ userId: listMembers.userId }).from(listMembers)
		.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, userId), eq(listMembers.status, 'accepted'), eq(listMembers.permission, 'write'))).get();
	return member ? { ok: true, list } : { ok: false, status: 403, error: 'forbidden' };
}

/** "1.5" as "1,5" in Polish, French and German. */
function formatAmount(value: number, lang: Lang): string {
	const text = String(Math.round(value * 100) / 100);
	return lang === 'en' ? text : text.replace('.', ',');
}

/** One ingredient of one planned meal, already scaled to the planned servings. */
export type PlannedIngredient = { ingredientId: string; entryId: string; recipeTitle: string; name: string; amount: number | null; unit: string | null; excluded: boolean };

/**
 * Lines of planned ingredients: one per product (name in any spelling, word order and
 * Polish inflection ignored) and base unit. Masses add up in grams, volumes in
 * millilitres, pieces as pieces; other units only with the same unit.
 */
export function sumPlannedIngredients(ingredients: PlannedIngredient[], lang: Lang = 'pl'): PlanShoppingLine[] {
	type Group = { key: string; name: string; unitLabel: string | null; base: string; kind: string; total: number | null; recipes: Set<string>; excluded: boolean };
	const groups = new Map<string, Group>();
	for (const ingredient of ingredients) {
		const info = unitInfo(ingredient.unit);
		const product = catalogNameKey(ingredient.name) || ingredient.name.trim().toLocaleLowerCase();
		const key = `${ingredient.excluded ? 'x' : 'p'}:${product}|${info.base}`;
		let group = groups.get(key);
		if (!group) {
			group = { key, name: ingredient.name.trim(), unitLabel: ingredient.unit?.trim() || null, base: info.base, kind: info.kind, total: null, recipes: new Set(), excluded: ingredient.excluded };
			groups.set(key, group);
		}
		group.recipes.add(ingredient.recipeTitle);
		if (ingredient.amount !== null) group.total = (group.total ?? 0) + ingredient.amount * info.factor;
	}
	return [...groups.values()].map(group => {
		let amount: number | null = null;
		let unit: string | null = null;
		if (group.total !== null) {
			if (group.kind === 'other') {
				amount = Math.round(group.total * 100) / 100;
				unit = group.unitLabel;
			} else {
				const readable = readableQuantity(group.total, group.base);
				amount = readable.amount;
				unit = readable.unit || null;
			}
		} else if (group.kind === 'other') unit = group.unitLabel;
		const quantityInfo = amount !== null ? [formatAmount(amount, lang), unit].filter(Boolean).join(' ') : null;
		return { key: group.key, name: group.name, quantityInfo, amount, unit, recipes: [...group.recipes], status: group.excluded ? 'excluded' : 'add' } satisfies PlanShoppingLine;
	});
}

/** Planned meals of the chosen days and their scaled ingredients, for the requester only. */
export function loadPlannedIngredients(userId: string, request: PlanShoppingRequest): { days: PlanShoppingDay[]; ingredients: PlannedIngredient[]; notes: string[] } {
	const entries = db.select({
		id: mealPlanEntries.id, date: mealPlanEntries.date, recipeId: mealPlanEntries.recipeId, note: mealPlanEntries.note, servings: mealPlanEntries.servings,
		recipeTitle: recipes.title, recipeServings: recipes.servings
	}).from(mealPlanEntries)
		.leftJoin(recipes, and(eq(recipes.id, mealPlanEntries.recipeId), eq(recipes.userId, userId)))
		.where(and(eq(mealPlanEntries.userId, userId), inArray(mealPlanEntries.date, request.dates)))
		.orderBy(asc(mealPlanEntries.date), asc(mealPlanEntries.createdAt), asc(mealPlanEntries.id)).all();

	const days = new Map<string, PlanShoppingDay>();
	const notes: string[] = [];
	const meals: Array<{ entryId: string; recipeId: string; title: string; factor: number }> = [];
	for (const entry of entries) {
		const day = days.get(entry.date) ?? { date: entry.date, entries: [] };
		days.set(entry.date, day);
		if (entry.recipeId && entry.recipeTitle) {
			const recipeServings = Math.max(1, entry.recipeServings ?? 1);
			const servings = request.servings?.[entry.id] ?? entry.servings ?? recipeServings;
			day.entries.push({ id: entry.id, title: entry.recipeTitle, servings, recipeServings, recipeId: entry.recipeId });
			meals.push({ entryId: entry.id, recipeId: entry.recipeId, title: entry.recipeTitle, factor: servings / recipeServings });
		} else if (entry.note?.trim()) {
			day.entries.push({ id: entry.id, title: entry.note.trim(), servings: 0, recipeServings: 0, recipeId: null });
			notes.push(entry.note.trim());
		}
	}

	const recipeIds = [...new Set(meals.map(meal => meal.recipeId))];
	const rows = recipeIds.length ? db.select().from(recipeIngredients).where(inArray(recipeIngredients.recipeId, recipeIds))
		.orderBy(asc(recipeIngredients.sortOrder), asc(recipeIngredients.id)).all() : [];
	const ingredientIds = rows.map(row => row.id);
	const excluded = new Set(ingredientIds.length ? db.select({ id: recipeIngredientExclusions.ingredientId }).from(recipeIngredientExclusions)
		.where(and(eq(recipeIngredientExclusions.userId, userId), inArray(recipeIngredientExclusions.ingredientId, ingredientIds))).all().map(row => row.id) : []);
	const byRecipe = new Map<string, typeof rows>();
	for (const row of rows) byRecipe.set(row.recipeId, [...(byRecipe.get(row.recipeId) ?? []), row]);

	const ingredients: PlannedIngredient[] = [];
	for (const meal of meals) for (const row of byRecipe.get(meal.recipeId) ?? []) {
		const value = amountValue(row.amount);
		ingredients.push({
			ingredientId: row.id, entryId: meal.entryId, recipeTitle: meal.title, name: row.name, unit: row.unit,
			amount: value === null ? null : value * meal.factor, excluded: excluded.has(row.id)
		});
	}
	return { days: [...days.values()], ingredients, notes };
}

/** What would go to the list, and why the rest would not. */
export function previewPlanShopping(userId: string, request: PlanShoppingRequest): { ok: true; preview: PlanShoppingPreview } | Failure {
	if (request.listId) {
		const access = writableShoppingList(userId, request.listId);
		if (!access.ok) return access;
	}
	const lang: Lang = (LANGS as readonly string[]).includes(request.lang ?? '') ? request.lang as Lang : 'pl';
	const { days, ingredients, notes } = loadPlannedIngredients(userId, request);
	const lines = sumPlannedIngredients(ingredients, lang);
	if (request.listId) {
		const onList = new Set(db.select({ name: items.name }).from(items)
			.where(and(eq(items.listId, request.listId), eq(items.isChecked, false))).all().map(item => catalogNameKey(item.name)).filter(Boolean));
		for (const line of lines) if (line.status === 'add' && onList.has(catalogNameKey(line.name))) line.status = 'on_list';
	}
	const seenNotes = new Set<string>();
	for (const note of notes) {
		const key = `n:${note.toLocaleLowerCase()}`;
		if (seenNotes.has(key)) continue;
		seenNotes.add(key);
		lines.push({ key, name: note, quantityInfo: null, amount: null, unit: null, recipes: [], status: 'note' });
	}
	return { ok: true, preview: { days, lines, listId: request.listId ?? null } };
}

/**
 * Writes the chosen lines (by key) to the list; without `keys`, every line that
 * would be added (status add). Lines are computed again here, never taken from the browser.
 */
export function addPlanShopping(userId: string, request: PlanShoppingRequest & { listId: string; keys?: string[] }): { ok: true; added: number; listId: string } | Failure {
	const access = writableShoppingList(userId, request.listId);
	if (!access.ok) return access;
	const result = previewPlanShopping(userId, request);
	if (!result.ok) return result;
	const chosen = request.keys ? new Set(request.keys) : null;
	const toAdd = result.preview.lines.filter(line => chosen ? chosen.has(line.key) : line.status === 'add');
	const added = insertListItems(userId, access.list, toAdd.map(line => ({ name: line.name, quantityInfo: line.quantityInfo })));
	return { ok: true, added, listId: request.listId };
}

/** New unchecked entries on a list, announced to its members like any added entry. */
export function insertListItems(userId: string, list: typeof lists.$inferSelect, entries: Array<{ name: string; quantityInfo: string | null }>): number {
	if (!entries.length) return 0;
	const creator = db.select({ username: users.username }).from(users).where(eq(users.id, userId)).get();
	const categoryPreferenceMap = getCategoryPreferenceMap(userId);
	const ts = dbNow();
	for (const entry of entries) {
		const id = generateId(16);
		const categoryOverride = resolveCategoryOverrideForCreate(entry.name, null, categoryPreferenceMap);
		db.insert(items).values({ id, listId: list.id, name: entry.name, quantityInfo: entry.quantityInfo, isChecked: false, categoryOverride, createdBy: userId, createdAt: ts, updatedAt: ts }).run();
		db.insert(itemHistory).values({ userId, name: entry.name, useCount: 1, lastUsedAt: ts })
			.onConflictDoUpdate({ target: [itemHistory.userId, itemHistory.name], set: { useCount: sql`${itemHistory.useCount} + 1`, lastUsedAt: ts } }).run();
		const newItem = toAddedItemEventPayload({ id, listId: list.id, name: entry.name, quantityInfo: entry.quantityInfo, isChecked: false, checkedAt: null, categoryOverride, createdBy: userId, createdAt: ts, updatedAt: ts }, creator?.username ?? null);
		emitToListMembers(list.id, { type: 'item_added', listId: list.id, item: newItem, listUpdatedAt: ts, byUserId: userId });
	}
	db.update(lists).set({ updatedAt: ts }).where(eq(lists.id, list.id)).run();
	schedulePushForItemAdded({
		listId: list.id,
		listName: list.name,
		itemName: entries[0].name + (entries.length > 1 ? ` + ${entries.length - 1}` : ''),
		adderUserId: userId,
		adderUsername: creator?.username ?? 'Jemand',
		url: `/listen/${list.id}`
	});
	return entries.length;
}
