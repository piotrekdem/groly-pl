// A recipe from plain text: pasted by the person, or the visible text of a page or
// HTML file without recipe markup (JSON-LD / microdata). Sections are found by
// their headings in Polish, French, English and German ("Składniki",
// "Ingrédients", "Ingredients", "Zutaten" / "Przygotowanie", "Préparation",
// "Method", "Zubereitung"); servings and times by their labels. Pure function: no
// network, nothing outside the given text is read.
import { parseIngredientLine } from './recipeIngredientParser';

export type TextRecipe = {
	title: string;
	description: string | null;
	servings: number;
	prepTime: number | null;
	cookTime: number | null;
	ingredients: Array<{ amount: string | null; unit: string | null; name: string }>;
	steps: Array<{ stepNumber: number; text: string }>;
};

export const MAX_RECIPE_TEXT = 100_000;

const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/gu, 'l').replace(/Ł/gu, 'L').toLocaleLowerCase('en');

const INGREDIENTS_HEADING = /^(?:skladniki|lista skladnikow|potrzebne skladniki|ingredients?|ingredienti|zutaten|ingredients? list|ce qu'il (?:vous )?faut)\b(?:\s+\S+){0,4}\s*:?\s*$/u;
const STEPS_HEADING = /^(?:przygotowanie|sposob przygotowania|sposob wykonania|wykonanie|kroki|preparation|etapes|etapes de preparation|instructions?|method|directions|steps|how to make it|zubereitung|anleitung|so wird'?s gemacht)\b(?:\s+\S+){0,3}\s*:?\s*$/u;
const OTHER_HEADING = /^(?:uwagi|wskazowki|porady|notatki|notes?|tips?|astuces?|conseils?|hinweise?|tipps?|wartosci odzywcze|nutrition|valeurs nutritionnelles|nahrwerte|komentarze|comments?|commentaires?|kommentare|podobne przepisy|related recipes|recettes similaires|ahnliche rezepte)\b/u;

const SERVINGS = [
	/(?:porcj[ae]|liczba porcji|ilosc porcji|serves|servings?|yield|makes|portionen|fur|pour|ilosc osob|dla)\s*:?\s*(\d{1,3})/u,
	/(\d{1,3})\s*(?:porcj|osob|os\.|personnes?|parts?|portions?|servings?|people|personen|portionen|stuck)/u
];

/** Minutes in "20 min", "1 h 20 min", "1 godz. 20 min", "1 Std. 15 Min.", "45 minutes". */
export function minutesIn(text: string): number | null {
	const value = fold(text);
	const hours = value.match(/(\d+(?:[.,]\d+)?)\s*(?:h\b|godz|godzin|hours?|hrs?|heures?|std|stunden?)/u);
	const minutes = value.match(/(\d+)\s*(?:min|minut|minutes?|mins?)\b/u);
	if (!hours && !minutes) return null;
	return Math.round((hours ? Number(hours[1].replace(',', '.')) * 60 : 0) + (minutes ? Number(minutes[1]) : 0)) || null;
}

// "Czas przygotowania: 15 min", "Temps de préparation : 20 min", "Arbeitszeit: 10 Min."
// anywhere on a short meta line ("Für 2 Personen · Arbeitszeit: 10 Min. · Kochzeit: 15 Min.").
const PREP_LABEL = /(?:^|[^\p{L}])(?:czas przygotowania|przygotowanie|temps de preparation|preparation|prep(?:aration)? time|prep|vorbereitungszeit|vorbereitung|zubereitungszeit|arbeitszeit)\s*:\s*([^·|;]+)/u;
const COOK_LABEL = /(?:^|[^\p{L}])(?:czas gotowania|czas pieczenia|czas smazenia|gotowanie|pieczenie|temps de cuisson|cuisson|cook(?:ing)? time|bake time|kochzeit|backzeit|garzeit)\s*:\s*([^·|;]+)/u;

const BULLET = /^(?:[-–—•*·▪◦‣✓☐□]\s*)/u;
const STEP_NUMBER = /^(?:(?:krok|[ée]tape|step|schritt)\s*\d+\s*[:.)-]?\s*|\d{1,2}\s*[.)]\s+)/iu;

function servingsIn(line: string): number | null {
	const value = fold(line);
	for (const pattern of SERVINGS) {
		const match = value.match(pattern);
		if (match) {
			const servings = Number(match[1]);
			if (servings > 0 && servings <= 100) return servings;
		}
	}
	return null;
}

/** Lines of text with the meta lines (servings, times) taken out. */
function readMeta(lines: string[]) {
	let servings: number | null = null, prepTime: number | null = null, cookTime: number | null = null;
	const rest: string[] = [];
	for (const line of lines) {
		const key = fold(line);
		if (line.length > 120 || BULLET.test(line)) { rest.push(line); continue; }
		const prep = key.match(PREP_LABEL);
		const cook = key.match(COOK_LABEL);
		const prepMinutes = prep ? minutesIn(prep[1]) : null;
		const cookMinutes = cook ? minutesIn(cook[1]) : null;
		const found = line.length <= 80 && !parseIngredientLine(line)?.unit ? servingsIn(line) : null;
		if (prepMinutes === null && cookMinutes === null && found === null) { rest.push(line); continue; }
		prepTime ??= prepMinutes;
		cookTime ??= cookMinutes;
		servings ??= found;
	}
	return { servings, prepTime, cookTime, rest };
}

/** Looks like an ingredient: a list item, or a line starting with a quantity. */
const looksLikeIngredient = (line: string) => BULLET.test(line) || /^\d|^[½¼¾⅓⅔]/u.test(line) || line.length <= 40;

export function parseRecipeText(input: string, options: { title?: string | null } = {}): TextRecipe | null {
	const lines = input.slice(0, MAX_RECIPE_TEXT).split(/\r?\n/u).map(line => line.replace(/\s+/gu, ' ').trim()).filter(Boolean);
	if (!lines.length) return null;
	const { servings, prepTime, cookTime, rest } = readMeta(lines);
	const ingredientsAt = rest.findIndex(line => INGREDIENTS_HEADING.test(fold(line)));
	const stepsAt = rest.findIndex((line, index) => index > ingredientsAt && STEPS_HEADING.test(fold(line)));
	const sectionEnd = (from: number) => {
		const next = rest.findIndex((line, index) => index > from && (INGREDIENTS_HEADING.test(fold(line)) || STEPS_HEADING.test(fold(line)) || OTHER_HEADING.test(fold(line))));
		return next === -1 ? rest.length : next;
	};

	let ingredientLines: string[] = [];
	let stepLines: string[] = [];
	let headerEnd = 0;
	if (ingredientsAt !== -1) {
		headerEnd = ingredientsAt;
		ingredientLines = rest.slice(ingredientsAt + 1, stepsAt !== -1 && stepsAt > ingredientsAt ? Math.min(stepsAt, sectionEnd(ingredientsAt)) : sectionEnd(ingredientsAt));
		if (stepsAt !== -1) stepLines = rest.slice(stepsAt + 1, sectionEnd(stepsAt));
	} else if (stepsAt !== -1) {
		// No ingredient heading: the short lines before the steps are the ingredients.
		const before = rest.slice(0, stepsAt);
		const firstIngredient = before.findIndex((line, index) => index > 0 && looksLikeIngredient(line) && parseIngredientLine(line.replace(BULLET, ''))?.amount);
		headerEnd = firstIngredient === -1 ? Math.min(1, before.length) : firstIngredient;
		ingredientLines = before.slice(headerEnd).filter(looksLikeIngredient);
		stepLines = rest.slice(stepsAt + 1, sectionEnd(stepsAt));
	} else {
		// No headings at all: quantities and list items, then sentences.
		const firstIngredient = rest.findIndex((line, index) => index > 0 && (BULLET.test(line) || !!parseIngredientLine(line)?.amount));
		if (firstIngredient === -1) return null;
		headerEnd = firstIngredient;
		let index = firstIngredient;
		while (index < rest.length && (BULLET.test(rest[index]) || !!parseIngredientLine(rest[index])?.amount || (rest[index].length <= 40 && !/[.!?]$/u.test(rest[index])))) index++;
		ingredientLines = rest.slice(firstIngredient, index);
		stepLines = rest.slice(index);
	}

	const title = (options.title?.replace(/\s+/gu, ' ').trim() || rest.slice(0, Math.max(1, headerEnd)).find(line => !INGREDIENTS_HEADING.test(fold(line)) && !STEPS_HEADING.test(fold(line))) || '').slice(0, 200);
	if (!title) return null;
	const description = rest.slice(0, headerEnd).filter(line => line !== title && line.length > 20).join(' ').slice(0, 1000) || null;

	const ingredients = ingredientLines
		.map(line => line.replace(BULLET, '').trim())
		.filter(line => line && line.length <= 200 && !INGREDIENTS_HEADING.test(fold(line)))
		.map(line => {
			const parsed = parseIngredientLine(line);
			return { amount: parsed?.amount || null, unit: parsed?.unit || null, name: (parsed?.name || line).slice(0, 200) };
		})
		.filter(item => item.name)
		.slice(0, 100);
	const steps = stepLines
		.map(line => line.replace(BULLET, '').replace(STEP_NUMBER, '').trim())
		.filter(line => line.length >= 3)
		.slice(0, 100)
		.map((text, index) => ({ stepNumber: index + 1, text: text.slice(0, 2000) }));
	if (!ingredients.length && !steps.length) return null;
	return { title, description, servings: servings ?? 4, prepTime, cookTime, ingredients, steps };
}
