// Shape of the recipe and meal-plan cost answers, shared by the server and the browser.
import type { EstimateLine } from '#lib/shoppingEstimateTypes';

/** A sum in one currency: PLN and EUR are never added together. */
export type CostTotal = {
	currency: string;
	total: number;
	/** The total divided by the servings it is for. */
	perServing: number;
	/** Ingredients priced, and how many of those prices are older than `staleAfterMonths`. */
	priced: number;
	stale: number;
};

export type CostMissing = { no_price: number; unit_mismatch: number; unknown_quantity: number };

export type RecipeCost = {
	servings: number;
	lines: EstimateLine[];
	totals: CostTotal[];
	missing: CostMissing;
	staleAfterMonths: number;
};

export type PlanMealCost = { entryId: string; date: string; title: string; servings: number; totals: CostTotal[]; missing: number };

export type PlanCost = {
	meals: PlanMealCost[];
	/** The chosen days' ingredients summed per product, as they would be bought. */
	lines: EstimateLine[];
	totals: CostTotal[];
	servings: number;
	missing: CostMissing;
	staleAfterMonths: number;
};
