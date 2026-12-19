// Shape of the meal-plan shopping preview, shared by the server and the browser.

/** add: goes to the list; on_list: an unchecked entry of that product is there; excluded: the person left it out of the recipe; note: a plan note without a recipe. */
export type PlanShoppingStatus = 'add' | 'on_list' | 'excluded' | 'note';

export type PlanShoppingLine = {
	key: string;
	name: string;
	/** What goes into the list entry's quantity field ("1,5 kg", "3", "2 łyżki"). */
	quantityInfo: string | null;
	amount: number | null;
	unit: string | null;
	/** Titles of the recipes the line comes from. */
	recipes: string[];
	status: PlanShoppingStatus;
};

export type PlanShoppingDay = {
	date: string;
	entries: Array<{ id: string; title: string; servings: number; recipeServings: number; recipeId: string | null }>;
};

export type PlanShoppingPreview = { days: PlanShoppingDay[]; lines: PlanShoppingLine[]; listId: string | null };
