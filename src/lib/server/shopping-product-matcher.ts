type MatchableProduct = {
	id: string;
	name: string;
	brand?: string | null;
	barcode?: string | null;
	unit?: string | null;
};

type IncomingProduct = {
	name: string;
	brand?: string | null;
	barcode?: string | null;
	unit?: string | null;
};

// Transliterate characters that Unicode decomposition does not reduce to a base
// letter. The rest of the normalization is Unicode-aware and language-neutral.
const SPECIAL_LETTERS: Record<string, string> = {
	ł: 'l', ø: 'o', đ: 'd', ð: 'd', æ: 'ae', œ: 'oe', ß: 'ss',
	ı: 'i', ħ: 'h', ŧ: 't', þ: 'th', ŋ: 'n'
};

function foldText(value: string): string {
	return Array.from(value.normalize('NFKD').toLocaleLowerCase()).map(char => {
		if (SPECIAL_LETTERS[char]) return SPECIAL_LETTERS[char];
		return /\p{M}/u.test(char) ? '' : char;
	}).join('');
}

function normalizeText(value: string): string {
	return foldText(value)
		.replace(/1\s*\/\s*2/g, ' demi ')
		.replace(/½/g, ' demi ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

const UNIT_ALIASES: Record<string, string[]> = {
	kg: ['kg', 'kgs', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'kilogramo', 'kilogramos', 'chilogrammo', 'chilogrammi', 'kilogramm', 'kilogramme', 'килограмм', 'килограмма', 'килограммов'],
	g: ['g', 'gr', 'gram', 'grams', 'gramme', 'grammes', 'gramo', 'gramos', 'grammi', 'gramm', 'gramma', 'г', 'гр', 'грамм', 'грамма', 'граммов'],
	l: ['l', 'lt', 'ltr', 'liter', 'liters', 'litre', 'litres', 'litro', 'litros', 'litri', 'litre', 'litern', 'litru', 'litra', 'litry', 'litr', 'litres', 'литр', 'литра', 'литры', 'литров'],
	ml: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'millilitro', 'millilitros', 'millilitri', 'milliliter', 'миллилитр', 'миллилитра'],
	cl: ['cl', 'centiliter', 'centiliters', 'centilitre', 'centilitres', 'centilitro', 'centilitros', 'centilitri']
};

const UNIT_TO_CANONICAL = new Map<string, string>();
for (const [canonical, aliases] of Object.entries(UNIT_ALIASES)) {
	for (const alias of aliases) UNIT_TO_CANONICAL.set(normalizeText(alias), canonical);
}

const UNIT_PATTERN = Object.values(UNIT_ALIASES).flat().sort((a, b) => b.length - a.length)
	.map(alias => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

const SIZE_REGEX = new RegExp(
	`(?<![\\p{L}\\p{N}])(\\d+(?:[.,]\\d+)?)\\s*(${UNIT_PATTERN})(?![\\p{L}\\p{N}])`,
	'iu'
);

function canonicalUnit(value?: string | null): string | null {
	if (!value) return null;
	const normalized = normalizeText(value);
	return UNIT_TO_CANONICAL.get(normalized) ?? null;
}

function packageSize(value: string): string | null {
	const normalized = foldText(value);
	const match = normalized.match(SIZE_REGEX);
	if (!match) return null;
	const amount = Number(match[1].replace(',', '.'));
	if (!Number.isFinite(amount) || amount <= 0) return null;
	const unit = canonicalUnit(match[2]);
	if (!unit) return null;
	if (unit === 'kg') return `g:${Math.round(amount * 1000)}`;
	if (unit === 'g') return `g:${Math.round(amount)}`;
	if (unit === 'l') return `ml:${Math.round(amount * 1000)}`;
	if (unit === 'cl') return `ml:${Math.round(amount * 10)}`;
	return `ml:${Math.round(amount)}`;
}

function brandKey(value?: string | null): string {
	return normalizeText(value ?? '');
}

function nameKey(value: string): string {
	return normalizeText(value.replace(SIZE_REGEX, ' '))
		.replace(/\b(?:demi\s+ecreme|semi\s+skimmed|half\s+fat)\b/g, 'demi ecreme');
}

function editDistance(a: string, b: string): number {
	const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		let diagonal = previous[0];
		previous[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const above = previous[j];
			previous[j] = Math.min(
				previous[j] + 1,
				previous[j - 1] + 1,
				diagonal + (a[i - 1] === b[j - 1] ? 0 : 1)
			);
			diagonal = above;
		}
	}
	return previous[b.length];
}

function tokensMatch(a: string, b: string): boolean {
	if (a === b) return true;
	const longest = Math.max(a.length, b.length);
	const shortest = Math.min(a.length, b.length);
	if (shortest < 5 || longest - shortest > 2) return false;
	const distance = editDistance(a, b);
	const allowedDistance = longest >= 9 ? 2 : 1;
	return distance <= allowedDistance && 1 - distance / longest >= 0.85;
}

function tokenDiceScore(left: Set<string>, right: Set<string>): number {
	let intersection = 0;
	const used = new Set<string>();
	for (const token of left) {
		const match = [...right].find(candidate => !used.has(candidate) && tokensMatch(token, candidate));
		if (match) {
			intersection++;
			used.add(match);
		}
	}
	return (2 * intersection) / (left.size + right.size);
}

/**
 * Conservative, language-neutral matching:
 * - barcode has priority;
 * - Unicode-aware normalization and multilingual metric-unit aliases;
 * - conflicting known brands or package sizes block a match;
 * - typo-tolerant matching is limited to near-identical tokens.
 */
export function findMatchingShoppingProduct<T extends MatchableProduct>(
	products: T[],
	incoming: IncomingProduct
): T | undefined {
	const barcode = incoming.barcode?.trim();
	if (barcode) {
		const byBarcode = products.find(product => product.barcode === barcode);
		if (byBarcode) return byBarcode;
	}

	const incomingName = nameKey(incoming.name);
	const incomingBrand = brandKey(incoming.brand);
	const incomingSize = packageSize(incoming.name) ?? packageSize(incoming.unit ?? '');
	const incomingUnit = canonicalUnit(incoming.unit);
	const eligible = products.filter(product => {
		const existingBrand = brandKey(product.brand);
		if (incomingBrand && existingBrand && incomingBrand !== existingBrand) return false;
		const existingSize = packageSize(product.name) ?? packageSize(product.unit ?? '');
		if (incomingSize !== existingSize) return false;
		const existingUnit = canonicalUnit(product.unit);
		if (!incomingSize && incomingUnit && existingUnit && incomingUnit !== existingUnit) return false;
		return true;
	});

	const exact = eligible.find(product => nameKey(product.name) === incomingName);
	if (exact) return exact;

	const incomingTokens = new Set(incomingName.split(' ').filter(Boolean));
	if (incomingTokens.size < 2) return undefined;

	let best: T | undefined;
	let bestScore = 0;
	for (const product of eligible) {
		const candidateTokens = new Set(nameKey(product.name).split(' ').filter(Boolean));
		if (candidateTokens.size < 2) continue;
		const score = tokenDiceScore(incomingTokens, candidateTokens);
		if (score > bestScore) {
			best = product;
			bestScore = score;
		}
	}
	return bestScore >= 0.88 ? best : undefined;
}
