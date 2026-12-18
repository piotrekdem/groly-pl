// Deterministic, local-only parser for shopping-list entries (PL/FR/EN/DE).
// Speech recognition itself is provided by the browser (Web Speech API), which in
// some browsers (e.g. Chrome) is processed by the browser vendor's cloud service.
// Only this text parser is guaranteed to run locally; it calls no external service.
import { foldProductText, normalizeProductText } from '#lib/productText';

export interface ParsedShoppingItem { name: string; quantityInfo: string; }

/**
 * - `voice`: text dictated through the microphone. Conjunctions ("i", "and", "et",
 *   "und") separate items, number words are understood and Polish names are
 *   reduced to their base form.
 * - `typed`: text typed by hand. Only commas, semicolons and new lines separate
 *   items ("Sól i pieprz" stays one item) and only digit quantities are read.
 */
export type ShoppingInputSource = 'voice' | 'typed';

export interface ParseShoppingInputOptions {
	source: ShoppingInputSource;
	catalogNames?: string[];
}

const NUMBER_WORDS: Record<string, number> = {
	// Polish
	jeden: 1, jedna: 1, jedno: 1, jednego: 1, dwa: 2, dwie: 2, dwoch: 2, trzy: 3, trzech: 3, cztery: 4, czterech: 4,
	piec: 5, pieciu: 5, szesc: 6, szesciu: 6, siedem: 7, siedmiu: 7, osiem: 8, osmiu: 8, dziewiec: 9, dziewieciu: 9,
	dziesiec: 10, dziesieciu: 10, jedenascie: 11, dwanascie: 12, trzynascie: 13, czternascie: 14, pietnascie: 15,
	szesnascie: 16, siedemnascie: 17, osiemnascie: 18, dziewietnascie: 19, dwadziescia: 20, trzydziesci: 30,
	czterdziesci: 40, piecdziesiat: 50, szescdziesiat: 60, siedemdziesiat: 70, osiemdziesiat: 80, dziewiecdziesiat: 90, sto: 100,
	pol: 0.5, poltora: 1.5, poltorej: 1.5, cwierc: 0.25,
	// French
	deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13,
	quatorze: 14, quinze: 15, seize: 16, vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60, cent: 100,
	demi: 0.5, demie: 0.5,
	// English
	one: 1, two: 2, three: 3, four: 4, five: 5, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
	thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
	thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, half: 0.5,
	// German
	eins: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwolf: 12,
	dreizehn: 13, vierzehn: 14, funfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19, zwanzig: 20,
	dreissig: 30, vierzig: 40, funfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90, hundert: 100,
	halb: 0.5, halbe: 0.5, halben: 0.5, eineinhalb: 1.5, anderthalb: 1.5
};
const TENS = new Set([20, 30, 40, 50, 60, 70, 80, 90]);
// Articles count as "one" only directly before a unit ("a kilo", "un litre", "ein Kilo").
const ARTICLES: Record<string, number> = { a: 1, an: 1, un: 1, une: 1, ein: 1, eine: 1, einen: 1, einem: 1, einer: 1 };
const GERMAN_UNITS: Record<string, number> = { ein: 1, eins: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9 };

const UNIT_ALIASES: Record<string, string> = {
	kg: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg', kilogramm: 'kg', kilogramme: 'kg', kilogrammes: 'kg', kilograma: 'kg', kilogramy: 'kg', kilogramow: 'kg',
	dag: 'dag', deko: 'dag', dkg: 'dag', dekagram: 'dag', dekagramy: 'dag', dekagramow: 'dag',
	g: 'g', gram: 'g', grams: 'g', grama: 'g', gramy: 'g', gramm: 'g', gramme: 'g', grammes: 'g', gramow: 'g',
	l: 'l', litr: 'l', litry: 'l', litra: 'l', litrow: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
	ml: 'ml', mililitr: 'ml', mililitry: 'ml', mililitrow: 'ml', millilitr: 'ml', millilitry: 'ml', millilitre: 'ml', millilitres: 'ml', milliliter: 'ml', milliliters: 'ml',
	szt: 'szt.', sztuka: 'szt.', sztuki: 'szt.', sztuk: 'szt.', piece: 'szt.', pieces: 'szt.', stueck: 'szt.', stuck: 'szt.',
	opak: 'opak.', opakowanie: 'opak.', opakowania: 'opak.', opakowan: 'opak.', paczka: 'opak.', paczki: 'opak.', paczek: 'opak.', paquet: 'opak.', paquets: 'opak.', sachet: 'opak.', sachets: 'opak.', pack: 'opak.', packs: 'opak.', packet: 'opak.', packets: 'opak.', packung: 'opak.', packungen: 'opak.',
	karton: 'karton', kartony: 'karton', kartonow: 'karton', carton: 'karton', cartons: 'karton', kartons: 'karton',
	kostka: 'kostka', kostki: 'kostka', kostek: 'kostka',
	butelka: 'butelka', butelki: 'butelka', butelek: 'butelka', bouteille: 'butelka', bouteilles: 'butelka', bottle: 'butelka', bottles: 'butelka', flasche: 'butelka', flaschen: 'butelka',
	puszka: 'puszka', puszki: 'puszka', puszek: 'puszka', boite: 'puszka', boites: 'puszka', can: 'puszka', cans: 'puszka', dose: 'puszka', dosen: 'puszka'
};
// Words between a unit and the product name: "kilo de pommes", "two cartons of milk".
const CONNECTORS = new Set(['de', 'du', 'des', 'of', 'von']);
const CONJUNCTIONS = new Set(['i', 'oraz', 'et', 'and', 'und']);
// A new item never starts right after a preposition: "ciastka z czekoladą".
const PREPOSITIONS = new Set(['z', 'ze', 'w', 'we', 'na', 'do', 'bez', 'dla', 'po', 'od', 'a', 'au', 'aux', 'de', 'du', 'des', 'd', 'with', 'without', 'of', 'in', 'mit', 'ohne', 'im', 'vom', 'zum', 'zur', 'fur']);
const COMMANDS = new Set(['kup', 'kupic', 'dodaj', 'dodac', 'wez', 'prosze', 'acheter', 'achetez', 'ajoute', 'ajouter', 'prends', 'prendre', 'achete', 'buy', 'get', 'please', 'add', 'bring', 'kaufen', 'kauf', 'bitte', 'nimm', 'nehmen']);

// Folded Polish inflections -> folded base form, used for comparisons only.
const POLISH_FORMS: Record<string, string> = {
	mleka: 'mleko', mleku: 'mleko', mlekiem: 'mleko',
	ziemniakow: 'ziemniaki', ziemniakom: 'ziemniaki', ziemniakami: 'ziemniaki',
	bulek: 'bulki', bulka: 'bulki', bulke: 'bulki', bulce: 'bulki',
	chleby: 'chleb', chleba: 'chleb', chlebem: 'chleb',
	jajek: 'jajka', jajkami: 'jajka', jajkom: 'jajka',
	masla: 'maslo', maslem: 'maslo',
	wody: 'woda', wode: 'woda', maki: 'maka', cukru: 'cukier', sera: 'ser', serow: 'sery', makaronu: 'makaron',
	pomidorow: 'pomidory', ogorkow: 'ogorki', jablek: 'jablka', bananow: 'banany', cebuli: 'cebula', jogurtow: 'jogurty',
	jogurtu: 'jogurt', soku: 'sok', sokow: 'soki', kawy: 'kawa', herbaty: 'herbata', ryzu: 'ryz', piwa: 'piwo', mielonego: 'mielone',
	szynki: 'szynka', kielbasy: 'kielbasa', smietany: 'smietana', ryby: 'ryba', czekolady: 'czekolada', oliwy: 'oliwa',
	oleju: 'olej', soli: 'sol', pieprzu: 'pieprz', kaszy: 'kasza', twarogu: 'twarog'
};
// Spoken Polish forms -> display base form (with diacritics), applied to single-word voice items.
const POLISH_DISPLAY_FORMS: Record<string, string> = {
	mleka: 'mleko', ziemniakow: 'ziemniaki', bulek: 'bułki', chleba: 'chleb', jajek: 'jajka', masla: 'masło',
	wody: 'woda', maki: 'mąka', cukru: 'cukier', sera: 'ser', makaronu: 'makaron', pomidorow: 'pomidory',
	ogorkow: 'ogórki', jablek: 'jabłka', bananow: 'banany', cebuli: 'cebula', jogurtow: 'jogurty', jogurtu: 'jogurt',
	soku: 'sok', sokow: 'soki', kawy: 'kawa', herbaty: 'herbata', ryzu: 'ryż', piwa: 'piwo', mielonego: 'mielone',
	szynki: 'szynka', kielbasy: 'kiełbasa', smietany: 'śmietana', ryby: 'ryba', czekolady: 'czekolada', oliwy: 'oliwa',
	oleju: 'olej', soli: 'sól', pieprzu: 'pieprz', kaszy: 'kasza', twarogu: 'twaróg'
};
// Common product nouns (folded base forms). In dictated text without commas they
// mark where the next product starts, but only after a recognised product noun:
// "ziemniaków makaron" -> 2 items, "świeże mleko" or "peanut butter" -> 1 item.
const COMMON_PRODUCTS = new Set([
	'mleko', 'chleb', 'bulki', 'maslo', 'ser', 'sery', 'jajka', 'jogurt', 'jogurty', 'smietana', 'twarog', 'makaron', 'ryz', 'kasza',
	'maka', 'cukier', 'sol', 'pieprz', 'olej', 'oliwa', 'ocet', 'kawa', 'herbata', 'woda', 'sok', 'soki', 'napoje', 'piwo', 'wino',
	'ziemniaki', 'pomidory', 'ogorki', 'cebula', 'czosnek', 'marchew', 'jablka', 'banany', 'cytryny', 'pomarancze', 'salata',
	'kurczak', 'mieso', 'mielone', 'szynka', 'kielbasa', 'boczek', 'ryba', 'tunczyk', 'ciastka', 'czekolada', 'lody', 'chipsy',
	'platki', 'miod', 'dzem', 'ketchup', 'majonez', 'musztarda', 'papier', 'mydlo', 'szampon', 'pasta',
	'lait', 'pain', 'beurre', 'fromage', 'oeufs', 'yaourt', 'pates', 'riz', 'farine', 'sucre', 'sel', 'cafe', 'eau', 'jus',
	'biere', 'vin', 'tomates', 'oignons', 'carottes', 'bananes', 'poulet', 'jambon', 'chocolat', 'biscuits',
	'milch', 'brot', 'brotchen', 'butter', 'kase', 'eier', 'joghurt', 'nudeln', 'reis', 'mehl', 'zucker', 'salz', 'kaffee', 'tee',
	'wasser', 'saft', 'bier', 'wein', 'kartoffeln', 'tomaten', 'zwiebeln', 'karotten', 'apfel', 'bananen', 'hahnchen', 'schinken', 'kekse'
]);

function fold(value: string): string {
	return foldProductText(value).replace(/^[.,;:!?]+|[.,;:!?]+$/g, '');
}

function lemma(token: string): string {
	return POLISH_FORMS[token] ?? token;
}

/** Folded, Polish-lemmatised key used to compare product names. */
export function normalizeShoppingProductName(value: string): string {
	return normalizeProductText(value).split(' ').map(lemma).join(' ');
}

function numberWord(token: string, allowWords: boolean): number | null {
	if (/^\d+(?:[.,]\d+)?$/.test(token)) return Number(token.replace(',', '.'));
	if (!allowWords) return null;
	if (token in NUMBER_WORDS) return NUMBER_WORDS[token];
	const halfCompound = token.match(/^(\p{L}+)einhalb$/u); // zweieinhalb
	if (halfCompound && GERMAN_UNITS[halfCompound[1]]) return GERMAN_UNITS[halfCompound[1]] + 0.5;
	const germanCompound = token.match(/^(\p{L}+?)und(\p{L}+)$/u); // fünfundzwanzig
	if (germanCompound && GERMAN_UNITS[germanCompound[1]] && TENS.has(NUMBER_WORDS[germanCompound[2]] ?? 0)) {
		return GERMAN_UNITS[germanCompound[1]] + NUMBER_WORDS[germanCompound[2]];
	}
	if (token.includes('-')) { // twenty-five, vingt-cinq, dix-sept, quatre-vingt-dix
		const parts = token.replace(/^quatre-vingts?/, 'quatrevingt').split('-');
		const values = parts.map(part => part === 'quatrevingt' ? 80 : part === 'et' ? 0 : NUMBER_WORDS[part]);
		if (values.every(value => value !== undefined && value >= 1 || value === 0)) return values.reduce((sum, value) => sum + value, 0);
	}
	return null;
}

type Quantity = { amount: number; unit: string | null; next: number };

/** Reads a quantity that starts at `index`: "2", "dwa", "1,5 kg", "pół kilo", "kilogram", "two cartons of". */
function readQuantity(words: string[], index: number, voice: boolean): Quantity | null {
	const token = fold(words[index] ?? '');
	if (!token) return null;
	const unitAt = (position: number) => UNIT_ALIASES[fold(words[position] ?? '')] ?? null;
	const skipConnector = (position: number) => {
		const next = fold(words[position] ?? '');
		return CONNECTORS.has(next) ? position + 1 : position;
	};
	let amount: number | null = null;
	let next = index + 1;
	if (voice && token === 'half' && ARTICLES[fold(words[index + 1] ?? '')] && unitAt(index + 2)) { amount = 0.5; next = index + 2; } // "half a kilo"
	else amount = numberWord(token, voice);
	if (amount === null && voice && ARTICLES[token] && unitAt(index + 1)) amount = ARTICLES[token];
	if (amount !== null) {
		// "twenty five", "dwadzieścia pięć", "vingt et un"
		const following = fold(words[next] ?? '');
		const following2 = fold(words[next + 1] ?? '');
		if (voice && TENS.has(amount)) {
			const units = NUMBER_WORDS[following];
			if (units !== undefined && units >= 1 && units <= 9) { amount += units; next++; }
			else if (following === 'et' && (following2 === 'un' || following2 === 'une')) { amount += 1; next += 2; }
		}
		// "dwa i pół", "two and a half", "deux et demi", "zwei und halb"
		const half = (position: number) => {
			const word = fold(words[position] ?? '');
			if (!CONJUNCTIONS.has(word)) return 0;
			let cursor = position + 1;
			if (ARTICLES[fold(words[cursor] ?? '')]) cursor++;
			return NUMBER_WORDS[fold(words[cursor] ?? '')] === 0.5 ? cursor + 1 - position : 0;
		};
		if (voice && amount >= 1) { const skip = half(next); if (skip) { amount += 0.5; next += skip; } }
		const unit = unitAt(next);
		if (unit) {
			next++;
			// "deux kilos et demi", "a kilo and a half"
			if (voice) { const skip = half(next); if (skip) { amount += 0.5; next += skip; } }
			return { amount, unit, next: skipConnector(next) };
		}
		if (!voice && words[next] === undefined) return null; // a bare number alone is a product name ("7", "4")
		return { amount, unit: null, next };
	}
	// A unit spoken without a number means one: "kilogram mielonego", "karton mleka".
	if (voice && UNIT_ALIASES[token] && words[index + 1] !== undefined) {
		return { amount: 1, unit: UNIT_ALIASES[token], next: skipConnector(index + 1) };
	}
	return null;
}

/** Reads a typed or dictated quantity at the end: "ziemniaki 5 kg", "jajka 10". */
function readTrailingQuantity(words: string[], voice: boolean): { amount: number; unit: string | null; length: number } | null {
	if (words.length < 2) return null;
	const last = fold(words[words.length - 1]);
	const unit = UNIT_ALIASES[last];
	if (unit && words.length >= 3) {
		const amount = numberWord(fold(words[words.length - 2]), voice);
		if (amount !== null) return { amount, unit, length: 2 };
	}
	if (voice) {
		const amount = numberWord(last, true);
		if (amount !== null && amount >= 1) return { amount, unit: null, length: 1 };
	}
	return null;
}

function formatQuantity(amount: number, unit: string | null): string {
	return `${Number(amount.toFixed(3))} ${unit ?? 'szt.'}`;
}

function catalogMatchLength(words: string[], index: number, catalog: string[][]): number {
	let best = 0;
	for (const tokens of catalog) {
		if (tokens.length <= best) continue;
		if (tokens.every((token, offset) => {
			const word = words[index + offset];
			return word !== undefined && normalizeShoppingProductName(word) === token;
		})) best = tokens.length;
	}
	return best;
}

function isKnownProduct(word: string, catalogHeads: Set<string>): boolean {
	const key = normalizeShoppingProductName(word);
	return COMMON_PRODUCTS.has(key) || catalogHeads.has(key);
}

function displayName(words: string[], voice: boolean): string {
	const name = words.join(' ').replace(/^[,;:]+|[,;:]+$/g, '').trim();
	if (!voice || words.length !== 1) return name;
	const base = POLISH_DISPLAY_FORMS[fold(name)];
	if (!base) return name;
	return name[0] === name[0].toLocaleUpperCase() && name[0] !== name[0].toLocaleLowerCase()
		? base[0].toLocaleUpperCase() + base.slice(1)
		: base;
}

function parseVoiceSegment(segment: string, catalog: string[][], catalogHeads: Set<string>): ParsedShoppingItem[] {
	const words = segment.split(/\s+/).filter(Boolean);
	while (words.length && COMMANDS.has(fold(words[0]))) words.shift();

	// Split at conjunctions, except inside a catalog name such as "sól i pieprz"
	// and inside quantities such as "dwa i pół kilo".
	const parts: string[][] = [[]];
	for (let index = 0; index < words.length;) {
		const catalogLength = catalogMatchLength(words, index, catalog);
		if (catalogLength > 1) { parts[parts.length - 1].push(...words.slice(index, index + catalogLength)); index += catalogLength; continue; }
		const quantity = readQuantity(words, index, true);
		if (quantity) { parts[parts.length - 1].push(...words.slice(index, quantity.next)); index = quantity.next; continue; }
		if (CONJUNCTIONS.has(fold(words[index]))) { parts.push([]); index++; continue; }
		parts[parts.length - 1].push(words[index]);
		index++;
	}

	const items: ParsedShoppingItem[] = [];
	for (const part of parts) {
		let name: string[] = [];
		let quantity: Quantity | null = null;
		let hasHead = false;
		const flush = () => {
			if (!name.length) return;
			let finalName = name;
			let quantityInfo = quantity ? formatQuantity(quantity.amount, quantity.unit) : '';
			if (!quantity) {
				const trailing = readTrailingQuantity(name, true);
				if (trailing) { finalName = name.slice(0, -trailing.length); quantityInfo = formatQuantity(trailing.amount, trailing.unit); }
			}
			const text = displayName(finalName, true);
			if (text) items.push({ name: text, quantityInfo });
		};
		for (let index = 0; index < part.length;) {
			const read = readQuantity(part, index, true);
			if (read) {
				const atEnd = read.next >= part.length;
				if (name.length && !quantity && atEnd) {
					// Quantity after the name at the end of a phrase: "ziemniaki 5 kilo".
					quantity = read;
					index = read.next;
					continue;
				}
				if (name.length) flush();
				name = []; quantity = read; hasHead = false;
				index = read.next;
				continue;
			}
			const catalogLength = catalogMatchLength(part, index, catalog);
			const previous = fold(part[index - 1] ?? '');
			const startsProduct = catalogLength > 0 || isKnownProduct(part[index], catalogHeads);
			if (name.length && hasHead && startsProduct && !PREPOSITIONS.has(previous)) {
				flush();
				name = []; quantity = null; hasHead = false;
			}
			const length = Math.max(catalogLength, 1);
			name.push(...part.slice(index, index + length));
			if (startsProduct) hasHead = true;
			index += length;
		}
		flush();
	}
	return items;
}

function parseTypedSegment(segment: string): ParsedShoppingItem[] {
	const words = segment.split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	const prefix = readQuantity(words, 0, false);
	if (prefix && prefix.next < words.length) {
		return [{ name: words.slice(prefix.next).join(' '), quantityInfo: formatQuantity(prefix.amount, prefix.unit) }];
	}
	const trailing = readTrailingQuantity(words, false);
	if (trailing) {
		return [{ name: words.slice(0, -trailing.length).join(' '), quantityInfo: formatQuantity(trailing.amount, trailing.unit) }];
	}
	return [{ name: words.join(' '), quantityInfo: '' }];
}

export function parseShoppingInput(input: string, options: ParseShoppingInputOptions): ParsedShoppingItem[] {
	const voice = options.source === 'voice';
	const catalog = voice
		? (options.catalogNames ?? []).map(name => normalizeShoppingProductName(name).split(' ').filter(Boolean)).filter(tokens => tokens.length)
		: [];
	const catalogHeads = new Set(catalog.filter(tokens => tokens.length === 1).map(tokens => tokens[0]));
	// A comma followed by a digit is a decimal separator ("1,5 kg").
	const segments = input.split(/\s*(?:,(?!\d)|;|\n)\s*/).map(part => part.trim()).filter(Boolean);
	return segments
		.flatMap(segment => voice ? parseVoiceSegment(segment, catalog, catalogHeads) : parseTypedSegment(segment))
		.filter(item => item.name);
}

/** Parser for text dictated through the microphone. */
export function parseShoppingVoiceList(input: string, catalogNames: string[] = []): ParsedShoppingItem[] {
	return parseShoppingInput(input, { source: 'voice', catalogNames });
}

/**
 * Finds a catalog product only when its normalised name is the same as the item's
 * (word order and Polish inflection ignored). Prefixes never match: "mleko" is not
 * "mleko kokosowe".
 */
export function findExactCatalogProduct<T extends { name: string }>(itemName: string, products: T[]): T | null {
	const key = normalizeShoppingProductName(itemName).split(' ').filter(Boolean).sort().join(' ');
	if (!key) return null;
	return products.find(product => normalizeShoppingProductName(product.name).split(' ').filter(Boolean).sort().join(' ') === key) ?? null;
}
