// Deterministic, local-only parser for spoken shopping-list entries.
export interface ParsedShoppingItem {
	name: string;
	quantityInfo: string;
}

const NUMBER_WORDS: Record<string, number> = {
	jeden: 1, jedna: 1, jedno: 1, dwa: 2, dwie: 2, trzy: 3, cztery: 4, piec: 5, szesc: 6, siedem: 7, osiem: 8, dziewiec: 9, dziesiec: 10,
	un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10,
	one: 1, two: 2, three: 3, four: 4, five: 5, seven: 7, eight: 8, nine: 9, ten: 10,
	eins: 1, ein: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10
};

const UNIT_ALIASES: Record<string, string> = {
	kg: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilogramm: 'kg', kilogramme: 'kg', kilogrammes: 'kg', kilograma: 'kg', kilogramy: 'kg', kilogramow: 'kg',
	g: 'g', gram: 'g', grams: 'g', gramm: 'g', gramme: 'g', grammes: 'g', gramow: 'g',
	l: 'l', litr: 'l', litry: 'l', litra: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l',
	ml: 'ml', millilitr: 'ml', millilitry: 'ml', millilitre: 'ml', millilitres: 'ml', milliliter: 'ml',
	szt: 'szt.', sztuka: 'szt.', sztuki: 'szt.', sztuk: 'szt.', piece: 'szt.', pieces: 'szt.', stueck: 'szt.', stuck: 'szt.',
	opak: 'opak.', opakowanie: 'opak.', opakowania: 'opak.', opakowan: 'opak.', paquet: 'opak.', paquets: 'opak.', pack: 'opak.', packs: 'opak.', packung: 'opak.', packungen: 'opak.',
	karton: 'karton', kostka: 'kostka', kostki: 'kostka', kartony: 'karton', kartonow: 'karton', carton: 'karton', cartons: 'karton', kartons: 'karton',
	butelka: 'butelka', butelki: 'butelka', bouteille: 'butelka', bouteilles: 'butelka', bottle: 'butelka', bottles: 'butelka', flasche: 'butelka', flaschen: 'butelka',
	puszka: 'puszka', puszki: 'puszka', boite: 'puszka', boites: 'puszka', can: 'puszka', cans: 'puszka', dose: 'puszka', dosen: 'puszka'
};

function normalizeToken(value: string): string {
	return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/ł/g, 'l').replace(/ß/g, 'ss').replace(/[.,]$/, '');
}

function parseNumber(value: string): number | null {
	const normalized = normalizeToken(value);
	if (/^\d+(?:[.,]\d+)?$/.test(normalized)) return Number(normalized.replace(',', '.'));
	return NUMBER_WORDS[normalized] ?? null;
}

function parseQuantity(text: string): ParsedShoppingItem | null {
	// Prefix form: "2 kg potatoes", "deux cartons de lait", "zwei Packungen Nudeln".
	const prefix = text.match(/^([\p{L}\d]+(?:[.,]\d+)?)\s+([\p{L}.]+)(?:\s+(?:de|du|des|d'|of))?\s+(.+)$/iu);
	if (prefix) {
		const amount = parseNumber(prefix[1]);
		const unit = UNIT_ALIASES[normalizeToken(prefix[2])];
		if (amount !== null && unit) return { name: prefix[3].trim(), quantityInfo: `${amount} ${unit}` };
	}
	// Suffix form: "milk 2 cartons", "potatoes 5 kilo".
	const suffix = text.match(/^(.+?)\s+([\p{L}\d]+(?:[.,]\d+)?)\s+([\p{L}.]+)$/u);
	if (suffix) {
		const amount = parseNumber(suffix[2]);
		const unit = UNIT_ALIASES[normalizeToken(suffix[3])];
		if (amount !== null && unit) return { name: suffix[1].trim(), quantityInfo: `${amount} ${unit}` };
	}
	return null;
}

function normalizeProductWord(value: string): string {
	const token = normalizeToken(value);
	const irregular: Record<string, string> = { mleka: 'mleko', masla: 'maslo', ziemniakow: 'ziemniaki' };
	return irregular[token] ?? token;
}
function splitAtCatalogNames(text: string, catalogNames: string[]): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	const names = catalogNames.map(name => name.trim().split(/\s+/).map(normalizeProductWord)).filter(tokens => tokens.length);
	const parts: string[] = [];
	let current: string[] = [];
	for (let i = 0; i < words.length;) {
		const match = names.filter(tokens => tokens[0] === normalizeProductWord(words[i])).sort((a,b) => b.length-a.length)
			.find(tokens => tokens.every((token, offset) => normalizeProductWord(words[i+offset] ?? '') === token));
		if (match && current.length) { parts.push(current.join(' ')); current = []; }
		const count = match?.length ?? 1; current.push(...words.slice(i,i+count)); i += count;
	}
	if (current.length) parts.push(current.join(' '));
	return parts.length > 1 ? parts : [text];
}
function parseItem(part: string): ParsedShoppingItem {
	const trimmed = part.trim();
	const parsed = parseQuantity(trimmed);
	return parsed?.name ? parsed : { name: trimmed, quantityInfo: '' };
}

export function parseShoppingVoiceList(input: string, catalogNames: string[] = []): ParsedShoppingItem[] {
	const cleaned = input.trim().replace(/^(?:(?:kup|kupic|dodaj|dodac|wez|prosze|acheter|achetez|ajoute|ajouter|prends|prendre|achete|buy|get|please|add|bring|kaufen|kauf|bitte|nimm|nehmen)\s+)+/i, '');
	if (!cleaned) return [];
	return cleaned
		.split(/\s*(?:,(?!\d)|[;\n]+|\s+(?:oraz|i|et|and|und)\s+)\s*/i)
		.map(part => part.trim())
		.filter(Boolean)
		.map(parseItem);
}
