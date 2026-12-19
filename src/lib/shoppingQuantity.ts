// Quantities of shopping-list entries and prices per base unit, for the cost
// estimate of a list. Pure functions, no network; shared by server and browser.
// Masses are compared in grams, volumes in millilitres, everything else in pieces.
import { foldProductText, normalizeProductText } from '#lib/productText';
import { roundMoney, unitPrice } from '#lib/shoppingMoney';
import { canonicalShoppingUnit, isShoppingSizeWord } from '#lib/shoppingVoiceParser';

export type QuantityBase = 'g' | 'ml' | 'piece';
/** An amount in a base unit; `unit` keeps the count unit as written ("opak.", "słoik"). */
export type BaseQuantity = { amount: number; base: QuantityBase; unit: string | null };

// Metric units read from package sizes in product names ("Mleko 1L", "Pâtes 500 g").
// The product matcher uses the same list, so a size blocks a match here and there alike.
export const PACKAGE_UNIT_ALIASES: Record<'kg' | 'g' | 'l' | 'ml' | 'cl', string[]> = {
	kg: ['kg', 'kgs', 'kilogram', 'kilograms', 'kilogramme', 'kilogrammes', 'kilogramo', 'kilogramos', 'chilogrammo', 'chilogrammi', 'kilogramm', 'килограмм', 'килограмма', 'килограммов'],
	g: ['g', 'gr', 'gram', 'grams', 'gramme', 'grammes', 'gramo', 'gramos', 'grammi', 'gramm', 'gramma', 'г', 'гр', 'грамм', 'грамма', 'граммов'],
	l: ['l', 'lt', 'ltr', 'liter', 'liters', 'litre', 'litres', 'litro', 'litros', 'litri', 'litern', 'litru', 'litra', 'litry', 'litr', 'литр', 'литра', 'литры', 'литров'],
	ml: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres', 'millilitro', 'millilitros', 'millilitri', 'миллилитр', 'миллилитра'],
	cl: ['cl', 'centiliter', 'centiliters', 'centilitre', 'centilitres', 'centilitro', 'centilitros', 'centilitri']
};

const PACKAGE_UNIT_BY_ALIAS = new Map<string, keyof typeof PACKAGE_UNIT_ALIASES>();
for (const [canonical, aliases] of Object.entries(PACKAGE_UNIT_ALIASES) as Array<[keyof typeof PACKAGE_UNIT_ALIASES, string[]]>) {
	for (const alias of aliases) PACKAGE_UNIT_BY_ALIAS.set(normalizeProductText(alias), canonical);
}

const PACKAGE_UNIT_PATTERN = [...new Set(Object.values(PACKAGE_UNIT_ALIASES).flat())].sort((a, b) => b.length - a.length)
	.map(alias => alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

/** A number followed by a metric unit, not glued to other letters or digits. */
export const PACKAGE_SIZE_REGEX = new RegExp(
	String.raw`(?<![\p{L}\p{N}])(\d+(?:[.,]\d+)?)\s*(${PACKAGE_UNIT_PATTERN})(?![\p{L}\p{N}])`,
	'iu'
);

/** kg, g, l, ml or cl for a metric unit word; null otherwise. */
export function canonicalPackageUnit(value?: string | null): keyof typeof PACKAGE_UNIT_ALIASES | null {
	if (!value) return null;
	return PACKAGE_UNIT_BY_ALIAS.get(normalizeProductText(value)) ?? null;
}

// Grams or millilitres in one unit. dag is read from list quantities only.
const METRIC: Record<string, { base: 'g' | 'ml'; factor: number }> = {
	kg: { base: 'g', factor: 1000 }, dag: { base: 'g', factor: 10 }, g: { base: 'g', factor: 1 },
	l: { base: 'ml', factor: 1000 }, cl: { base: 'ml', factor: 10 }, ml: { base: 'ml', factor: 1 }
};

const decimal = (text: string) => Number(text.replace(',', '.'));
// Same folding as the product matcher: lowercase, no diacritics.
const normalizeForSize = (value: string) => foldProductText(value);


/** Package size in a product name or unit field: "Pâtes 500G" -> 500 g, "Mleko 1,5 l" -> 1500 ml. */
export function packageAmount(value: string | null | undefined): { amount: number; base: 'g' | 'ml' } | null {
	if (!value) return null;
	const match = normalizeForSize(value).match(PACKAGE_SIZE_REGEX);
	if (!match) return null;
	const amount = decimal(match[1]);
	const unit = canonicalPackageUnit(match[2]);
	if (!unit || !Number.isFinite(amount) || amount <= 0) return null;
	const metric = METRIC[unit];
	return { amount: Math.round(amount * metric.factor * 1000) / 1000, base: metric.base };
}

/** Matcher key of a package size ("g:500", "ml:1000"); null without one. */
export function packageSize(value: string): string | null {
	const size = packageAmount(value);
	return size ? `${size.base}:${Math.round(size.amount)}` : null;
}

/**
 * Quantity of a shopping-list entry (`items.quantity_info`) in a base unit:
 * "" -> 1 piece, "3" / "3 szt." / "x3" / "3x" -> 3 pieces, "1,5 kg" -> 1500 g,
 * "20 dag" -> 200 g, "500 ml" -> 500 ml, "33 cl" -> 330 ml, "2 słoiki" -> 2 pieces (słoik),
 * "1 mały słoik" -> 1 piece. Text that is not a quantity gives null: it is never guessed.
 */
export function parseListQuantity(quantityInfo: string | null | undefined): BaseQuantity | null {
	const text = (quantityInfo ?? '').trim();
	if (!text) return { amount: 1, base: 'piece', unit: null };
	const match = text.match(/^(?:[x×]\s*)?(\d+\s*\/\s*\d+|\d+(?:[.,]\d+)?|½)\s*(?:[x×](?=\s|$))?\s*(.*)$/iu);
	if (!match) return null;
	const amount = match[1] === '½' ? 0.5 : match[1].includes('/')
		? (([top, bottom]) => bottom > 0 ? top / bottom : Number.NaN)(match[1].split('/').map(part => Number(part.trim())))
		: decimal(match[1]);
	if (!Number.isFinite(amount) || amount <= 0) return null;
	const words = match[2].split(/\s+/u).filter(Boolean);
	if (words.length && isShoppingSizeWord(words[0])) words.shift();
	if (words.length > 1) return null;
	if (!words.length) return { amount, base: 'piece', unit: null };
	const unit = canonicalShoppingUnit(words[0]) ?? canonicalPackageUnit(words[0]);
	if (!unit) return null;
	const metric = METRIC[unit];
	if (metric) return { amount: Math.round(amount * metric.factor * 1000) / 1000, base: metric.base, unit: null };
	return { amount, base: 'piece', unit: unit === 'szt.' ? null : unit };
}

/** One known price: `price` paid for `quantity` in `unit` of a product called `productName`. */
export type PriceObservation = { price: number; quantity: number; unit: string | null };

/** Price for `per` base units; `cost = price × amount / per`. */
export type PriceRate = { price: number; per: number; base: QuantityBase };

/**
 * Rates a price allows: per gram or millilitre for a metric unit ("3,11 for 1,25 kg"),
 * per piece otherwise, and both when the product name or unit field states the
 * package size ("Pâtes 500G" bought by the piece).
 */
export function priceRates(observation: PriceObservation, product: { name: string; unit?: string | null }): PriceRate[] {
	const { price, quantity } = observation;
	if (!Number.isFinite(price) || price < 0 || !Number.isFinite(quantity) || quantity <= 0) return [];
	const metric = METRIC[canonicalPackageUnit(observation.unit) ?? (normalizeProductText(observation.unit ?? '') === 'dag' ? 'dag' : '')];
	const pack = packageAmount(product.name) ?? packageAmount(product.unit);
	if (metric) {
		const rates: PriceRate[] = [{ price, per: quantity * metric.factor, base: metric.base }];
		if (pack && pack.base === metric.base) rates.push({ price, per: quantity * metric.factor / pack.amount, base: 'piece' });
		return rates;
	}
	const rates: PriceRate[] = [{ price, per: quantity, base: 'piece' }];
	if (pack) rates.push({ price, per: quantity * pack.amount, base: pack.base });
	return rates;
}

export type LineCost =
	| { status: 'priced'; cost: number; unitPrice: number; base: QuantityBase }
	| { status: 'unit_mismatch' }
	| { status: 'unknown_quantity' };

/**
 * Cost of a list entry from one price, rounded to cents only at the end. A mass
 * or volume is never turned into pieces (or back) without a package size:
 * "2 kg" of apples priced only per piece is `unit_mismatch`, not a guess.
 */
export function lineCost(quantity: BaseQuantity | null, rates: PriceRate[]): LineCost {
	if (!quantity) return { status: 'unknown_quantity' };
	const rate = rates.find(candidate => candidate.base === quantity.base);
	const perUnit = rate ? unitPrice(rate.price, rate.per) : null;
	if (!rate || perUnit === null) return { status: 'unit_mismatch' };
	return { status: 'priced', cost: roundMoney(unitPrice(rate.price * quantity.amount, rate.per)!), unitPrice: perUnit, base: rate.base };
}

/** Prices older than this many months are still used, but flagged as stale. */
export const STALE_PRICE_MONTHS = 12;

/** Whether a price paid at `purchasedAt` is older than 12 calendar months at `now`. */
export function isStalePrice(purchasedAt: number, now: number = Date.now()): boolean {
	const limit = new Date(now);
	limit.setUTCMonth(limit.getUTCMonth() - STALE_PRICE_MONTHS);
	return purchasedAt < limit.getTime();
}
