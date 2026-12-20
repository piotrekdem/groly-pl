// Units as the catalog, the shopping list and the list estimate show them: in the
// interface language (PL/FR/EN/DE), whatever spelling is stored ("szt", "sztuka",
// "opak.", "litr", "pcs"...). Stored values are never changed; only the display is.

export type UnitKind = 'piece' | 'pack' | 'kg' | 'g' | 'l' | 'ml' | 'cl';
/** Words for counted units in the interface language (from messages/*.json). */
export type UnitLabels = { piece: string; pack: string };

const ALIASES: Record<UnitKind, string[]> = {
	piece: ['szt', 'sztuka', 'sztuki', 'sztuk', 'pc', 'pcs', 'pce', 'pces', 'piece', 'pieces', 'pièce', 'pièces', 'stk', 'stück', 'stueck', 'st'],
	pack: ['opak', 'opakowanie', 'opakowania', 'opakowań', 'pack', 'packs', 'paquet', 'paquets', 'pqt', 'pkg', 'packung', 'packungen', 'pck'],
	kg: ['kg', 'kilo', 'kilos', 'kilogram', 'kilogramy', 'kilogramów', 'kilogramme', 'kilogrammes', 'kilogramm'],
	g: ['g', 'gr', 'gram', 'gramy', 'gramów', 'gramme', 'grammes', 'gramm'],
	l: ['l', 'lt', 'litr', 'litry', 'litrów', 'litre', 'litres', 'liter'],
	ml: ['ml', 'mililitr', 'mililitry', 'millilitre', 'millilitres', 'milliliter'],
	cl: ['cl']
};
const KIND_BY_ALIAS = new Map<string, UnitKind>();
for (const [kind, aliases] of Object.entries(ALIASES) as Array<[UnitKind, string[]]>) for (const alias of aliases) KIND_BY_ALIAS.set(alias, kind);

const keyOf = (unit: string) => unit.trim().toLocaleLowerCase('pl').replace(/\.+$/u, '');

/** What a stored unit means, or null for one the app does not know ("słoik"). */
export function unitKind(unit: string | null | undefined): UnitKind | null {
	return unit ? KIND_BY_ALIAS.get(keyOf(unit)) ?? null : null;
}

/** A stored unit in the interface language; an unknown one as written. */
export function unitLabel(unit: string | null | undefined, labels: UnitLabels): string {
	const kind = unitKind(unit);
	if (kind === 'piece' || kind === 'pack') return labels[kind];
	return kind ?? (unit ?? '').trim();
}

/** Units after a number in free text ("2 szt", "1 opakowanie", "1,5 litra" stays) in the interface language. */
export function localizeQuantityText(text: string | null | undefined, labels: UnitLabels): string {
	return (text ?? '').replace(/(\d+(?:[.,]\d+)?)(\s*)(\p{L}+\.?)(?![\p{L}\p{N}])/gu, (whole, amount: string, space: string, unit: string) => {
		const kind = unitKind(unit);
		if (!kind) return whole;
		const label = unitLabel(unit, labels);
		return `${amount}${space || (kind === 'piece' || kind === 'pack' ? ' ' : '')}${label}`;
	});
}

/** Smallest unit price worth showing: below it the price rounds to 0,00 and misleads. */
const MIN_SHOWN = 0.005;

/**
 * Price of one unit for the catalog. A price per gram or millilitre is shown per
 * kilogram or litre (0,01 € / g → 9,87 € / kg); a price that rounds to nothing
 * (0,00 € per pack) or cannot be worked out is null, shown as "—".
 */
export function catalogUnitPrice(observation: { price: number; quantity: number; unit: string | null }, fallbackUnit: string | null = null): { amount: number; unit: string | null } | null {
	const { price, quantity } = observation;
	if (!Number.isFinite(price) || !Number.isFinite(quantity) || price <= 0 || quantity <= 0) return null;
	const unit = observation.unit ?? fallbackUnit;
	const kind = unitKind(unit);
	let amount = price / quantity;
	let shown: string | null = unit;
	if (kind === 'g') { amount *= 1000; shown = 'kg'; }
	else if (kind === 'ml') { amount *= 1000; shown = 'l'; }
	else if (kind === 'cl') { amount *= 100; shown = 'l'; }
	if (!Number.isFinite(amount) || amount < MIN_SHOWN) return null;
	return { amount: Math.round(amount * 10000) / 10000, unit: shown };
}
