import type { Locale } from '#lib/paraglide/runtime';
import type { DateFormat, TimeFormat } from '#lib/dates';
import { DEFAULT_CATEGORY_ORDER } from '#lib/categories';

export type ItemSortDirection = 'az' | 'za';
export type ShoppingItemSortMode = 'category' | ItemSortDirection | 'off';

export type ListCategorySettings = {
	enabled: boolean;
	order: string[];
	itemSortDirection?: ItemSortDirection | null;
};

export function resolveShoppingItemSortMode(categoryEnabled: boolean, direction?: ItemSortDirection | null): ShoppingItemSortMode {
	if (direction === 'az' || direction === 'za') return direction;
	return categoryEnabled ? 'category' : 'off';
}

export type ShortcutAction = 'go' | 'add' | 'scanner' | 'log-tracker' | 'log-supplement';

export type Shortcut = {
	id: string;
	name: string;
	listId?: string;
	listName?: string;
	action: ShortcutAction;
};

export type RecipeSource = { name: string; url: string };

export type ShoppingSharingConsent = {
	catalog?: { participants?: boolean; global?: boolean };
	prices?: { participants?: boolean; global?: boolean };
	receipts?: { participants?: boolean; global?: boolean };
	history?: { participants?: boolean; global?: boolean };
};

export type UserSettings = {
	shoppingSharing?: ShoppingSharingConsent;
	lang?: Locale;
	timeZone?: string;
	dateFormat?: DateFormat;
	timeFormat?: TimeFormat;
	/** Read the previous local checklist preferences during the first initialization. */
	checklistDateFormat?: DateFormat;
	checklistTimeFormat?: TimeFormat;
	theme?: 'system' | 'light' | 'dark';
	colorScheme?: 'forest' | 'classic' | 'indigo';
	categorySortEnabled?: boolean;
	categoryOrder?: string[];
	itemSortDirection?: ItemSortDirection | null;
	listCategorySettings?: Record<string, ListCategorySettings>;
	shortcuts?: Shortcut[];
	/** User-defined recipe source links grouped by interface locale. */
	customRecipeSources?: Record<string, RecipeSource[]>;
	locationNavEnabled?: boolean;
	listLocationDisabled?: string[];
	itemLayout?: 'grid' | 'list';
	showAllCheckedItems?: boolean;
	showFavoriteIndicator?: boolean;
	showSupplementTracker?: boolean;
	showRecipes?: boolean;
	/** Never send photos of my receipts to a service outside the home network. */
	receiptsLocalOnly?: boolean;
	supplementSortOrder?: 'az' | 'za' | 'freq';
	waterTrackerEnabled?: boolean;
	waterGoalMl?: number;
	waterPresets?: [number, number];
	caffeineTrackerEnabled?: boolean;
	caffeineLimitMg?: number;
	caffeineHiddenDrinks?: string[];
	caffeineCustomAmounts?: Record<string, number>;
	meditationTrackerEnabled?: boolean;
	meditationDailyGoalMinutes?: number;
	meditationDefaultDurationMinutes?: number;
	meditationPrepSeconds?: number;
	meditationStartSound?: string;
	meditationEndSound?: string;
	meditationVolume?: number;
	moodTrackerEnabled?: boolean;
	moodWeeklyReviewEnabled?: boolean;
	dismissedMoodWeeklyReviewWeek?: string;
	nutritionTrackerEnabled?: boolean;
	hiddenMoodTags?: string[];
	greetingEnabled?: boolean;
	wakeLockLists?: boolean;
	wakeLockRecipes?: boolean;
	wakeLockMeditation?: boolean;
};

export const DEFAULT_SETTINGS = {
	lang: 'en' as Locale,
	categorySortEnabled: true,
	categoryOrder: [...DEFAULT_CATEGORY_ORDER]
};
