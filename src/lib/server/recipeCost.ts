// Cost of a recipe, of one serving and of the planned meals of chosen days, from
// the same catalog and prices as the shopping-list estimate (Stage 3): only the
// requester's products and those of owners who share prices (loadSharingAccess),
// a separate sum per currency and every old price marked stale. Read-only.
import { db } from '#lib/db';
import { recipeIngredients, recipes } from '#lib/db/schema';
import { and, asc, eq } from 'drizzle-orm';
import { amountValue, readableQuantity, unitInfo } from '#lib/recipeQuantities';
import { roundMoney } from '#lib/shoppingMoney';
import type { EstimateLine } from '#lib/shoppingEstimateTypes';
import type { CostMissing, CostTotal, PlanCost, PlanMealCost, RecipeCost } from '#lib/recipeCostTypes';
import { createEstimator, estimateTotals, type EstimateEntry } from '#lib/server/shoppingEstimate';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';
import { loadPlannedIngredients, sumPlannedIngredients, type PlanShoppingRequest } from '#lib/server/mealPlanShopping';
export type { CostTotal, PlanCost, PlanMealCost, RecipeCost };

export const COST_MAX_SERVINGS = 50;

/** An ingredient as a list entry the estimate understands: "1500 g" -> "1,5 kg", pieces as a bare number. */
export function ingredientQuantityInfo(amount: number | null, unit: string | null): string | null {
	if (amount === null) return null;
	const info = unitInfo(unit);
	if (info.kind === 'other') return `${String(roundMoney(amount)).replace('.', ',')} ${unit?.trim() ?? ''}`.trim();
	const readable = readableQuantity(amount * info.factor, info.base);
	return `${String(readable.amount).replace('.', ',')}${readable.unit ? ` ${readable.unit}` : ''}`;
}

type Priceable = EstimateEntry & { hasAmount: boolean };

/** Lines and totals; an ingredient without an amount ("sól do smaku") is never priced as one piece. */
function price(estimator: ReturnType<typeof createEstimator>, entries: Priceable[], servings: number) {
	const result = estimator.estimate(entries);
	const withoutAmount = new Set(entries.filter(entry => !entry.hasAmount).map(entry => entry.id));
	const lines: EstimateLine[] = result.lines.map(line => withoutAmount.has(line.itemId) && line.status !== 'no_price'
		? { ...line, status: 'unknown_quantity', cost: null, quantity: null }
		: line);
	const count = (status: EstimateLine['status']) => lines.filter(line => line.status === status).length;
	const missing: CostMissing = { no_price: count('no_price'), unit_mismatch: count('unit_mismatch'), unknown_quantity: count('unknown_quantity') };
	const totals: CostTotal[] = estimateTotals(lines).map(total => ({
		currency: total.currency, total: total.total, perServing: roundMoney(total.total / Math.max(1, servings)), priced: total.priced, stale: total.stale
	}));
	return { lines, totals, missing, staleAfterMonths: result.staleAfterMonths };
}

function sharingFor(userId: string) {
	const sharing = loadSharingAccess(userId, '');
	if (!sharing.ok) throw new Error(sharing.code);
	return sharing.access;
}

/** Cost of the requester's recipe for `servings` (its own servings by default); null when it is not theirs. */
export function recipeCost(userId: string, recipeId: string, servings?: number, now: number = Date.now()): RecipeCost | null {
	const recipe = db.select({ id: recipes.id, servings: recipes.servings }).from(recipes)
		.where(and(eq(recipes.id, recipeId), eq(recipes.userId, userId))).get();
	if (!recipe) return null;
	const own = Math.max(1, recipe.servings);
	const wanted = servings ?? own;
	const factor = wanted / own;
	const rows = db.select().from(recipeIngredients).where(eq(recipeIngredients.recipeId, recipe.id))
		.orderBy(asc(recipeIngredients.sortOrder), asc(recipeIngredients.id)).all();
	const entries: Priceable[] = rows.map(row => {
		const value = amountValue(row.amount);
		return { id: row.id, name: row.name, quantityInfo: ingredientQuantityInfo(value === null ? null : value * factor, row.unit), hasAmount: value !== null };
	});
	return { servings: wanted, ...price(createEstimator(userId, sharingFor(userId), now), entries, wanted) };
}

/**
 * Cost of the planned meals of the chosen days: each meal on its own (with the
 * cost of one serving) and the days' ingredients summed per product, the way
 * they would be bought. Excluded ingredients still count: they are eaten.
 */
export function planCost(userId: string, request: PlanShoppingRequest, now: number = Date.now()): PlanCost {
	const estimator = createEstimator(userId, sharingFor(userId), now);
	const { days, ingredients } = loadPlannedIngredients(userId, request);
	const meals: PlanMealCost[] = [];
	for (const day of days) for (const entry of day.entries) {
		if (!entry.recipeId) continue;
		const own = ingredients.filter(ingredient => ingredient.entryId === entry.id);
		const priced = price(estimator, own.map((ingredient, index) => ({
			id: `${entry.id}:${index}`, name: ingredient.name, quantityInfo: ingredientQuantityInfo(ingredient.amount, ingredient.unit), hasAmount: ingredient.amount !== null
		})), entry.servings);
		meals.push({ entryId: entry.id, date: day.date, title: entry.title, servings: entry.servings, totals: priced.totals, missing: priced.missing.no_price + priced.missing.unit_mismatch + priced.missing.unknown_quantity });
	}
	const servings = meals.reduce((sum, meal) => sum + meal.servings, 0);
	const summed = sumPlannedIngredients(ingredients.map(ingredient => ({ ...ingredient, excluded: false })));
	const week = price(estimator, summed.map(line => ({ id: line.key, name: line.name, quantityInfo: line.quantityInfo, hasAmount: line.amount !== null })), servings);
	return { meals, servings, ...week };
}
