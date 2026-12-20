// Live search of the product catalog ("Produkty"): from the first letter, without a
// search button, ignoring case and diacritics. Names in all four languages, the names
// printed on receipts and the shop article codes are searched; a word that starts with
// the query ranks above a match inside a word. Runs in the browser only.

/** Letters NFD does not split into a base letter and a diacritic. */
const SPECIAL: Record<string, string> = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', æ: 'ae', œ: 'oe', ß: 'ss', ı: 'i', ħ: 'h', þ: 'th' };

/** Lower case without diacritics (\p{Diacritic} after NFD): "Śliwki" → "sliwki", "Łosoś" → "losos". */
export function foldSearchText(value: string): string {
	return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('en').replace(/[łøđðæœßıħþ]/gu, char => SPECIAL[char] ?? char);
}

export type SearchableProduct = {
	name: string;
	names?: Array<{ name: string }>;
	receiptNames?: string[];
	storeCodes?: Array<{ code: string }>;
};

/** Every text a product can be found by, the shown name first. */
export function searchTexts(product: SearchableProduct, shown?: string): string[] {
	return [shown ?? product.name, product.name, ...(product.names ?? []).map(entry => entry.name), ...(product.receiptNames ?? []), ...(product.storeCodes ?? []).map(entry => entry.code)];
}

/** 2: every query word starts a word of the product; 1: every query word is inside its texts; 0: no match. */
export function searchScore(texts: string[], query: string): number {
	const terms = foldSearchText(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	if (!terms.length) return 2;
	const folded = texts.map(foldSearchText);
	const words = folded.flatMap(text => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
	let score = 2;
	for (const term of terms) {
		if (words.some(word => word.startsWith(term))) continue;
		if (folded.some(text => text.includes(term))) { score = 1; continue; }
		return 0;
	}
	return score;
}

/**
 * The products matching the query, word-start matches first; inside each group the
 * order stays as given (the chosen catalog order). An empty query keeps everything.
 */
export function searchProducts<T extends SearchableProduct>(products: readonly T[], query: string, shown?: (product: T) => string): T[] {
	if (!query.trim()) return [...products];
	const scored = products.map(product => ({ product, score: searchScore(searchTexts(product, shown?.(product)), query) })).filter(entry => entry.score > 0);
	return [...scored.filter(entry => entry.score === 2), ...scored.filter(entry => entry.score === 1)].map(entry => entry.product);
}
