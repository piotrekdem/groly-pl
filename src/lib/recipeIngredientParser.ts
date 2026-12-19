// Parser that turns free-text ingredient lines into structured rows, in the browser
// and on the server (recipe import). Recognises unit tokens in Polish, French,
// English and German, including multi-word units ("c. à soupe", "cuillère à café"),
// and drops the "de" / "d'" / "of" that links a unit to the ingredient.
// It only guesses: every result stays fully editable in the recipe editor, so a
// wrong split costs the user two seconds, never data.

export type ParsedIngredient = { amount: string; unit: string; name: string };

// Normalised (lowercase, no trailing dot) unit tokens. Singular + plural forms are
// listed explicitly to avoid fragile stemming.
const UNITS = new Set<string>([
	// metric weight / volume (shared)
	'g', 'gr', 'gramm', 'gram', 'grams', 'kg', 'mg', 'dag', 'dkg',
	'ml', 'cl', 'dl', 'l', 'liter', 'litre', 'litres', 'liters',
	// German
	'el', 'tl', 'msp', 'prise', 'prisen', 'stück', 'stk', 'st',
	'bund', 'dose', 'dosen', 'packung', 'packungen', 'pck', 'pkg', 'paket', 'päckchen',
	'becher', 'glas', 'gläser', 'tasse', 'tassen', 'scheibe', 'scheiben',
	'zehe', 'zehen', 'knolle', 'kopf', 'blatt', 'blätter', 'tropfen', 'schuss',
	'handvoll', 'würfel', 'kugel', 'kugeln', 'zweig', 'zweige', 'stange', 'stangen',
	'portion', 'portionen', 'flasche', 'flaschen', 'beutel', 'tube', 'tuben', 'spritzer',
	// Polish
	'szt', 'sztuka', 'sztuki', 'sztuk', 'opak', 'opakowanie', 'opakowania', 'opakowań',
	'łyżeczka', 'łyżeczki', 'łyżeczek', 'łyżka', 'łyżki', 'łyżek', 'szczypta', 'szczypty',
	'ząbek', 'ząbki', 'plaster', 'plastry', 'kromka', 'kromki', 'pęczek', 'pęczki',
	'puszka', 'puszki', 'butelka', 'butelki', 'szklanka', 'szklanki', 'filiżanka', 'filiżanki',
	'garść', 'garście',
	// English
	'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
	'cup', 'cups', 'tbsp', 'tbs', 'tablespoon', 'tablespoons',
	'tsp', 'teaspoon', 'teaspoons', 'pinch', 'pinches', 'clove', 'cloves',
	'can', 'cans', 'pack', 'packs', 'slice', 'slices', 'bunch', 'bunches',
	'stick', 'sticks', 'dash', 'dashes', 'drop', 'drops', 'handful', 'handfuls',
	'sprig', 'sprigs', 'quart', 'quarts', 'pint', 'pints', 'gallon', 'gallons',
	'piece', 'pieces',
	// French
	'gramme', 'grammes', 'litre', 'càs', 'càc', 'cs', 'cc', 'cuillère', 'cuillères', 'pincée', 'pincées',
	'gousse', 'gousses', 'sachet', 'sachets', 'boîte', 'boîtes', 'verre', 'verres', 'tranche', 'tranches',
	'botte', 'bottes', 'morceau', 'morceaux', 'brin', 'brins', 'feuille', 'feuilles', 'pot', 'pots',
	'bouquet', 'bouquets', 'tasse', 'pièce', 'pièces', 'noix', 'filet', 'zeste'
]);

// Units of several words, longest first, matched case-insensitively at the start.
const MULTI_WORD_UNITS: Array<[RegExp, string]> = [
	[/^(?:c\.?\s*à\s*s\.?|c\.?\s*à\s*soupe|cuill(?:è|e)res?\s+à\s+soupe)(?=\s|$)/iu, 'c. à soupe'],
	[/^(?:c\.?\s*à\s*c\.?|c\.?\s*à\s*café|cuill(?:è|e)res?\s+à\s+café)(?=\s|$)/iu, 'c. à café'],
	[/^(?:fl\.?\s*oz)(?=\s|$)/iu, 'fl oz']
];

/** "de", "d'", "of" between the unit and the ingredient ("200 g de farine", "2 cups of flour"). */
export const LINK_WORD = /^(?:de\s+|d['’]\s*|of\s+)/iu;

/** Whether a word is a unit this parser knows ("EL.", "szt", "pincées"). */
export const isKnownUnit = (token: string) => UNITS.has(token.toLowerCase().replace(/\.+$/u, ''));

/** A multi-word unit at the start of the text, with the text after it. */
export function leadingMultiWordUnit(text: string): { unit: string; rest: string } | null {
	const found = MULTI_WORD_UNITS.find(([pattern]) => pattern.test(text));
	return found ? { unit: found[1], rest: text.replace(found[0], '').trim().replace(LINK_WORD, '').trim() } : null;
}

// Matches a leading quantity: mixed fraction (1 1/2), fraction (1/2), decimal with
// optional range (2-3, 1,5), or a single unicode fraction (½).
const AMOUNT_RE =
	/^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?|[½¼¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘])/;

// Leading list markers / bullets to strip before parsing.
const BULLET_RE = /^[-–—•*·▪◦‣]\s*/;

export function parseIngredientLine(raw: string): ParsedIngredient | null {
	let line = raw.trim();
	if (!line) return null;
	line = line.replace(BULLET_RE, '').trim();
	if (!line) return null;

	let amount = '';
	let unit = '';

	const m = AMOUNT_RE.exec(line);
	if (m) {
		amount = m[0].replace(/\s*[-–]\s*/, '-').trim();
		line = line.slice(m[0].length).trim();

		// Unit = a known multi-word unit, or the first word right after the amount if known.
		const multi = MULTI_WORD_UNITS.find(([pattern]) => pattern.test(line));
		const tok = multi ? null : /^([\p{L}.]+)/u.exec(line);
		if (multi) {
			unit = multi[1];
			line = line.replace(multi[0], '').trim();
		} else if (tok) {
			const norm = tok[1].toLowerCase().replace(/\.+$/, '');
			if (UNITS.has(norm)) {
				unit = tok[1].replace(/\.+$/, '');
				line = line.slice(tok[1].length).trim();
			}
		}
		if (unit || amount) line = line.replace(LINK_WORD, '').trim();
	}

	const name = line.trim();
	if (!name && !amount && !unit) return null;
	return { amount, unit, name };
}

export function parseIngredientText(text: string): ParsedIngredient[] {
	return text
		.split(/\r?\n/)
		.map(parseIngredientLine)
		.filter((x): x is ParsedIngredient => x !== null && (x.name !== '' || x.amount !== ''));
}
