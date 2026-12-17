// Canonical unit strings stored in DB (German)
export const SUPPLEMENT_UNITS = ['Stück', 'g', 'ml', 'Tablette', 'Kapsel'];

const DE_TO_EN: Record<string, string> = {
	'Kapsel': 'Capsule',
	'Tablette': 'Tablet',
	'Stück': 'Piece',
	'Portion': 'Serving',
};

const FR_UNITS: Record<string, string> = {
	'Kapsel': 'gélule',
	'Tablette': 'comprimé',
	'Stück': 'pièce',
	'Portion': 'portion',
};

const PL_UNITS: Record<string, string> = {
	'Kapsel': 'kapsułka', 'Tablette': 'tabletka', 'Stück': 'sztuka', 'Portion': 'porcja'
};

export function displayUnit(unit: string, lang: string): string {
	if (lang === 'en') return DE_TO_EN[unit] ?? unit;
	if (lang === 'fr') return FR_UNITS[unit] ?? unit;
	if (lang === 'pl') return PL_UNITS[unit] ?? unit;
	return unit;
}

const DE_SHORT: Record<string, string> = {
	'Kapsel': 'Kps.',
	'Tablette': 'Tbl.',
	'Stück': 'Stk.',
	'Portion': 'Port.',
	'g': 'g',
	'ml': 'ml',
};

const FR_SHORT: Record<string, string> = {
	'Kapsel': 'gél.', 'Tablette': 'compr.', 'Stück': 'pce', 'Portion': 'port.', 'g': 'g', 'ml': 'ml'
};

const PL_SHORT: Record<string, string> = {
	'Kapsel': 'kaps.', 'Tablette': 'tabl.', 'Stück': 'szt.', 'Portion': 'por.', 'g': 'g', 'ml': 'ml'
};

const EN_SHORT: Record<string, string> = {
	'Kapsel': 'Cap.',
	'Tablette': 'Tab.',
	'Stück': 'pc.',
	'Portion': 'srv.',
	'g': 'g',
	'ml': 'ml',
};

export function shortUnit(unit: string, lang: string): string {
	const map = lang === 'en' ? EN_SHORT : lang === 'fr' ? FR_SHORT : lang === 'pl' ? PL_SHORT : DE_SHORT;
	return map[unit] ?? unit;
}
