// Local dictionary of item names: the names of the user's own products (base and
// alternative names) and the names kept from earlier receipts. A name OCR misread
// ("MAIS JEUNES GRAIMS", "NUTRIMEAL Pu") is compared with them letter by letter, and
// the nearest one is offered on a row to check. Only a suggestion: nothing is
// changed until the user takes it. Pure functions, no service.
import { editDistance } from './fuzzy';

export type DictionaryEntry = {
	name: string;
	/** Catalog product the name belongs to, null for a name kept from an old receipt only. */
	productId: string | null;
	/** Bought at the store of the receipt before: preferred on a tie. */
	sameStore?: boolean;
};
export type NameSuggestion = { name: string; productId: string | null };

/** Name compared letter by letter: capitals without accents, one space between words. */
export function dictionaryKey(name: string): string {
	return name.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleUpperCase('en').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Edits allowed between a read name and a dictionary name: a quarter of the letters, from 1 at 4 letters. */
export function allowedNameEdits(length: number): number {
	return length < 4 ? 0 : Math.max(1, Math.floor(length / 4));
}

/**
 * The dictionary name nearest to a read name, or null when none is close enough or
 * the read name already is one. On equal distance a name bought at the same store
 * wins, then a catalog product over an old receipt name.
 */
export function suggestName(read: string, entries: DictionaryEntry[]): NameSuggestion | null {
	const key = dictionaryKey(read);
	if (!key) return null;
	let best: { entry: DictionaryEntry; distance: number } | null = null;
	for (const entry of entries) {
		const other = dictionaryKey(entry.name);
		if (!other) continue;
		if (other === key) return null;
		const limit = allowedNameEdits(Math.max(key.length, other.length));
		const distance = editDistance(key, other, limit);
		if (distance > limit) continue;
		const better = !best || distance < best.distance
			|| (distance === best.distance && Boolean(entry.sameStore) && !best.entry.sameStore)
			|| (distance === best.distance && Boolean(entry.sameStore) === Boolean(best.entry.sameStore) && entry.productId !== null && best.entry.productId === null);
		if (better) best = { entry, distance };
	}
	return best ? { name: best.entry.name, productId: best.entry.productId } : null;
}
