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

function normalizeText(value: string): string {
	return value
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLocaleLowerCase()
		.replace(/1\s*\/\s*2/g, ' demi ')
		.replace(/½/g, ' demi ')
		.replace(/[-_.,;:()[\]{}]/g, ' ')
		.replace(/[^a-z0-9\s]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function packageSize(value: string): string | null {
	const normalized = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
	const match = normalized.match(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*(kg|g|l|ml|cl)(?:\s|$)/);
	if (!match) return null;
	const amount = Number(match[1].replace(',', '.'));
	if (!Number.isFinite(amount) || amount <= 0) return null;
	const unit = match[2];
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
	return normalizeText(value.replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|g|l|ml|cl)\b/gi, ' '))
		.replace(/\bdemi\s+ecreme\b/g, 'demi ecreme')
		.replace(/\bsemi\s+skimmed\b/g, 'demi ecreme')
		.replace(/\bhalf\s+fat\b/g, 'demi ecreme');
}

/**
 * Conservative matching: barcode or normalized exact name first. Fuzzy matching
 * is only allowed when package sizes are both known and identical (or both absent),
 * brands do not conflict, and token overlap is very high.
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
	const eligible = products.filter(product => {
		const existingBrand = brandKey(product.brand);
		if (incomingBrand && existingBrand && incomingBrand !== existingBrand) return false;
		const existingSize = packageSize(product.name) ?? packageSize(product.unit ?? '');
		if (incomingSize !== existingSize) return false;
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
		let intersection = 0;
		for (const token of incomingTokens) if (candidateTokens.has(token)) intersection++;
		const score = (2 * intersection) / (incomingTokens.size + candidateTokens.size);
		if (score > bestScore) {
			best = product;
			bestScore = score;
		}
	}
	return bestScore >= 0.88 ? best : undefined;
}
