// Deterministic, locale-independent text folding for comparing product names.
// Runs entirely locally; it needs no dictionaries or external services.

// Letters that Unicode decomposition does not reduce to a base letter.
const SPECIAL_LETTERS: Record<string, string> = {
	ł: 'l', ø: 'o', đ: 'd', ð: 'd', æ: 'ae', œ: 'oe', ß: 'ss',
	ı: 'i', ħ: 'h', ŧ: 't', þ: 'th', ŋ: 'n'
};

/** Lowercase, strip diacritics and transliterate special letters ("Łódź" -> "lodz"). Punctuation is kept. */
export function foldProductText(value: string): string {
	return Array.from(value.normalize('NFKD').toLowerCase())
		.map(char => SPECIAL_LETTERS[char] ?? (/\p{M}/u.test(char) ? '' : char))
		.join('');
}

/** Fold the text and reduce every run of non-letters/non-digits to one space. */
export function normalizeProductText(value: string): string {
	return foldProductText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
