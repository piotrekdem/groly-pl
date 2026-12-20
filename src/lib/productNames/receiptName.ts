// The name of a receipt line made ready for looking up a product: sizes, multipliers
// and till suffixes are dropped. Only used for the search; the name printed on the
// receipt is stored unchanged.

/** Till suffixes and own-brand codes that say nothing about the product. */
const TILL_WORDS = /^(?:FLOWPACK|FLOW|TRAD|TRADI|CDG|MDD|CRF|PP|LDC|BQT|BARQ|BARQUETTE|VRAC|PROMO|X)$/u;
const PAV = /^PAV\d+$/u;
/** Sizes and multipliers: 4X125G, 500G, 1,5L, 33CL, 1/2, X6, 6X. */
const SIZE = /^(?:\d+X\d+(?:[.,]\d+)?(?:G|KG|ML|CL|L)?|\d+(?:[.,]\d+)?(?:G|GR|KG|ML|CL|L)|\d+\/\d+|X\d+|\d+X|\d+)$/u;

/** "POIVRON TRICOLORE FLOWPACK" → "POIVRON TRICOLORE"; "MAIS JEUNES GRAINS 1/2" → "MAIS JEUNES GRAINS". */
export function receiptSearchName(name: string): string {
	const tokens = name.normalize('NFKC').trim().split(/\s+/u).filter(Boolean);
	const kept = tokens.filter(token => {
		const upper = token.toLocaleUpperCase().replace(/[.,;:]+$/u, '');
		return upper && !SIZE.test(upper) && !TILL_WORDS.test(upper) && !PAV.test(upper);
	});
	return kept.join(' ').replace(/\s+/gu, ' ').trim() || name.trim();
}
