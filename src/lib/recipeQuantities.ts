// Numbers and units of recipe ingredients, for scaling servings and adding up a
// shopping list: "1 1/2", "½", "1,5", "2-3" become numbers; kg/g/mg/dag, l/ml/cl/dl
// and pieces become one base unit each (g, ml, pcs) so equal products add up.
// Other units (spoons, cups, cloves…) only add up with the very same unit.

const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8 };

function single(text: string): number | null {
	const value = text.trim();
	if (!value) return null;
	const mixed = value.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/u);
	if (mixed) return Number(mixed[2]) && Number(mixed[3]) ? Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]) : null;
	const fraction = value.match(/^(\d+)\s*\/\s*(\d+)$/u);
	if (fraction) return Number(fraction[2]) ? Number(fraction[1]) / Number(fraction[2]) : null;
	const withGlyph = value.match(/^(\d+(?:[.,]\d+)?)?\s*([½¼¾⅓⅔⅛⅜⅝⅞⅕⅖⅗⅘])$/u);
	if (withGlyph) return (withGlyph[1] ? Number(withGlyph[1].replace(',', '.')) : 0) + FRACTIONS[withGlyph[2]];
	if (/^\d+(?:[.,]\d+)?$/u.test(value)) return Number(value.replace(',', '.'));
	return null;
}

/**
 * Amount as a number. A range ("2-3", "1–2") counts as its upper end: a shopping
 * list should not come up short. Null when there is no number ("do smaku").
 */
export function amountValue(amount: string | null | undefined): number | null {
	const text = (amount ?? '').trim();
	if (!text) return null;
	const range = text.split(/\s*[-–]\s*/u);
	if (range.length === 2) return single(range[1]) ?? single(range[0]);
	return single(text);
}

export type UnitKind = 'mass' | 'volume' | 'count' | 'other';
/** Base unit and how many base units one of this unit is. */
export type UnitInfo = { kind: UnitKind; base: string; factor: number };

const MASS: Record<string, number> = { mg: 0.001, g: 1, gr: 1, gram: 1, grams: 1, gramm: 1, gramme: 1, grammes: 1, dag: 10, dkg: 10, kg: 1000, oz: 28.35, ounce: 28.35, ounces: 28.35, lb: 453.6, lbs: 453.6, pound: 453.6, pounds: 453.6 };
const VOLUME: Record<string, number> = { ml: 1, cl: 10, dl: 100, l: 1000, liter: 1000, litre: 1000, liters: 1000, litres: 1000, 'fl oz': 29.57 };
const COUNT = new Set(['', 'szt', 'sztuka', 'sztuki', 'sztuk', 'stück', 'stk', 'st', 'pcs', 'pc', 'piece', 'pieces', 'pièce', 'pièces']);

/** Unit spelled the same way whatever its case or final dot ("EL." -> "el"). */
export const unitKey = (unit: string | null | undefined) => (unit ?? '').trim().toLocaleLowerCase().replace(/\.+$/u, '');

export function unitInfo(unit: string | null | undefined): UnitInfo {
	const key = unitKey(unit);
	if (key in MASS) return { kind: 'mass', base: 'g', factor: MASS[key] };
	if (key in VOLUME) return { kind: 'volume', base: 'ml', factor: VOLUME[key] };
	if (COUNT.has(key)) return { kind: 'count', base: 'pcs', factor: 1 };
	return { kind: 'other', base: key, factor: 1 };
}

/** A total in base units shown in a readable unit: 1500 g -> 1.5 kg, 750 ml -> 750 ml. */
export function readableQuantity(value: number, base: string): { amount: number; unit: string } {
	const round = (number: number, places: number) => Math.round(number * 10 ** places) / 10 ** places;
	if (base === 'g') return value >= 1000 ? { amount: round(value / 1000, 3), unit: 'kg' } : { amount: round(value, 1), unit: 'g' };
	if (base === 'ml') return value >= 1000 ? { amount: round(value / 1000, 3), unit: 'l' } : { amount: round(value, 1), unit: 'ml' };
	return { amount: round(value, 2), unit: base === 'pcs' ? '' : base };
}

/** Amount for other servings: "2" for 4 servings is "1" for 2 servings; text without a number stays. */
export function scaleAmount(amount: string | null | undefined, factor: number): string | null {
	const value = amountValue(amount);
	if (value === null) return amount?.trim() || null;
	const scaled = Math.round(value * factor * 100) / 100;
	return String(scaled);
}
