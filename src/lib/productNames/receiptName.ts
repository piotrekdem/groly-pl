// The name of a receipt line made ready for looking up a product: sizes, multipliers
// and till suffixes are dropped. Only used for the search; the name printed on the
// receipt is stored unchanged.

/** Till suffixes, pack words and own-brand codes that say nothing about the product. */
const TILL_WORDS = /^(?:FLOWPACK|FLOW|TRAD|TRADI|CDG|MDD|CRF|PP|LDC|BQT|BARQ|BARQUETTE|VRAC|PROMO|X|GR)$/u;
/** Pack phrases of more than one word: "FORMAT FAMILIAL", "BOUQUET GR" (a bunch). */
const TILL_PHRASES = [/(?:^|\s)FORMAT\s+FAMILIAL(?=\s|$)/giu, /(?:^|\s)BOUQUET\s+GR\.?(?=\s|$)/giu, /(?:^|\s)FMT\s+FAM(?:ILIAL)?(?=\s|$)/giu];
const PAV = /^PAV\d+$/u;
/** Plies of paper goods: 3PLIS, 2PLY, 3WARSTW, 3LAGIG. */
const PLIES = /^\d+(?:PLIS?|PLY|WARSTW\p{L}*|LAGIG)$/u;
/** Sizes and multipliers: 4X125G, 500G, 1,5L, 33CL, 1/2, X6, 6X. */
const SIZE = /^(?:\d+X\d+(?:[.,]\d+)?(?:G|KG|ML|CL|L)?|\d+(?:[.,]\d+)?(?:G|GR|KG|ML|CL|L)|\d+\/\d+|X\d+|\d+X|\d+)$/u;

/**
 * "POIVRON TRICOLORE FLOWPACK" → "POIVRON TRICOLORE"; "MAIS JEUNES GRAINS 1/2" → "MAIS
 * JEUNES GRAINS"; "PERSIL BOUQUET GR" → "PERSIL". The kept words stay as printed.
 */
export function receiptSearchName(name: string): string {
	let text = ` ${name.normalize('NFKC')} `;
	for (const phrase of TILL_PHRASES) text = text.replace(phrase, ' ');
	const tokens = text.trim().split(/\s+/u).filter(Boolean);
	const kept = tokens.filter(token => {
		// ",246G" (a weight cut from its leading 0) and "500G." count as sizes too.
		const upper = token.toLocaleUpperCase().replace(/^[.,;:]+|[.,;:]+$/gu, '');
		return upper && !SIZE.test(upper) && !TILL_WORDS.test(upper) && !PAV.test(upper) && !PLIES.test(upper);
	});
	return kept.join(' ').replace(/\s+/gu, ' ').trim() || name.trim();
}
