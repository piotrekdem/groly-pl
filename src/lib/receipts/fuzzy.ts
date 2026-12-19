// Small string-distance helpers for OCR text: no dictionary or service, just the
// number of edits between two words. Used to recognise a store chain or a known
// product name in a misread word ("CASTORAMOA" -> "CASTORAMA").

/**
 * Optimal string alignment distance (Damerau-Levenshtein without repeated edits of
 * one substring): insertions, deletions, substitutions and swaps of neighbours each
 * cost 1. Stops early and returns `limit + 1` once the distance exceeds `limit`.
 */
export function editDistance(a: string, b: string, limit = Infinity): number {
	if (a === b) return 0;
	if (Math.abs(a.length - b.length) > limit) return limit + 1;
	let previous2: number[] = [];
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		let rowMin = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, previous2[j - 2] + 1);
			current.push(value);
			if (value < rowMin) rowMin = value;
		}
		if (rowMin > limit) return limit + 1;
		previous2 = previous;
		previous = current;
	}
	return previous[b.length];
}

/** Edits allowed for a word of this length: none below 5 letters, 1 up to 7, then 2. */
export function allowedEdits(length: number): number {
	return length < 5 ? 0 : length < 8 ? 1 : 2;
}

/** Whether two words are the same word misread (by the length of the longer one). */
export function looksAlike(a: string, b: string): boolean {
	const limit = allowedEdits(Math.max(a.length, b.length));
	return editDistance(a, b, limit) <= limit;
}
