// The local check of the existing catalog: every 24 h in the background and on
// request ("Sprawdź katalog teraz"). Nothing leaves the container.
// - Missing PL/FR/EN/DE names are filled from the local dictionary, but only when
//   the product's cleaned name translates as a whole (every word known, one noun)
//   and the translation clashes with no other product. Manual, AI and receipt names
//   are never touched; nothing is ever deleted.
// - Pairs of products that look like one are only suggested ("Sugerowane scalenia"):
//   merging stays the user's decision, and a pair marked as different products is
//   never suggested again. Every query is limited to the given userId.
// - Categories are detected by the local list rules for products whose category the
//   user did not choose; a chosen one is never changed.
import { generateId } from '#lib/auth';
import { shoppingProductMergeRejections, shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { DICTIONARY_VERSION, PRODUCT_NAME_LOCALES } from '#lib/productNames/dictionary';
import { receiptSearchName } from '#lib/productNames/receiptName';
import { automaticProductNames, genericProductNames } from '#lib/productNames/translate';
import { normalizeProductText } from '#lib/productText';
import { catalogEntries, findNameConflict, isProductNameLocale, namesByProduct, refreshAutoCategory } from '#lib/server/shoppingProductNames';
import { catalogNameKey, normalizeShoppingProductName } from '#lib/shoppingVoiceParser';

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;

export const CATALOG_REVIEW_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Suggestions shown at most, the strongest first. */
export const MAX_MERGE_SUGGESTIONS = 30;
/** Products looked at for word likeness (the other rules have no limit). */
const MAX_WORD_COMPARED = 3000;
/** Share of common words two names need for a word-likeness suggestion. */
export const WORD_LIKENESS = 0.75;

/**
 * Fills the missing names of the user's products from the dictionary; returns how
 * many names were written.
 */
export function fillMissingNames(tx: Tx, userId: string, now = Date.now()): number {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const names = namesByProduct(tx, [userId]);
	const entries = catalogEntries(tx, userId);
	let written = 0;
	for (const product of products) {
		if (!isProductNameLocale(product.nameLocale)) continue;
		const rows = names.get(product.id) ?? [];
		const missing = PRODUCT_NAME_LOCALES.filter(locale => locale !== product.nameLocale && !rows.some(row => row.locale === locale));
		if (!missing.length) continue;
		// The name without sizes and till suffixes, translated as a whole or not at all.
		const translated = automaticProductNames(receiptSearchName(product.name), product.nameLocale);
		for (const locale of missing) {
			const name = translated[locale];
			if (!name || normalizeShoppingProductName(name) === normalizeShoppingProductName(product.name)) continue;
			if (findNameConflict(entries.filter(entry => entry.product.id !== product.id), name, product)) continue;
			tx.insert(shoppingProductNames).values({
				id: generateId(16), userId, productId: product.id, locale, name, normalizedName: normalizeShoppingProductName(name),
				source: 'auto', dictionaryVersion: DICTIONARY_VERSION, createdAt: now, updatedAt: now
			}).onConflictDoNothing().run();
			written++;
		}
	}
	return written;
}

/** Detects the categories of the user's products the user did not set; returns how many changed. */
export function fillMissingCategories(tx: Tx, userId: string): number {
	const products: Array<{ id: string; categorySource: string | null }> = tx.select({ id: shoppingProducts.id, categorySource: shoppingProducts.categorySource })
		.from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	return products.filter(product => product.categorySource !== 'manual' && refreshAutoCategory(tx, userId, product.id)).length;
}

export type MergeReason = 'same_name' | 'dictionary' | 'similar_words';
export type MergeSuggestion = { a: { id: string; name: string }; b: { id: string; name: string }; reason: MergeReason };

/** Flavours, colours and kinds that make two otherwise equal names two products. */
const VARIANT_WORDS = new Set(('vanille vanilla wanilia waniliowy waniliowa chocolat chocolate czekolada czekoladowy czekoladowa schoko schokolade '
	+ 'fraise strawberry truskawka truskawkowy truskawkowa erdbeere framboise raspberry malina malinowy himbeere citron lemon cytryna cytrynowy zitrone '
	+ 'nature naturalny naturalna natur plain light lekki zero bio eko sans bez ohne without avec z mit with '
	+ 'rouge red czerwony czerwona rot blanc white bialy biala weiss noir black czarny czarna schwarz vert green zielony zielona gruen jaune yellow zolty gelb').split(' '));
/** A size or pack: 500g, 1,5l, 4x125g, 33cl, 1/2. */
const SIZE = /^(?:\d+x)?\d+(?:[.,]\d+)?(?:g|gr|kg|ml|cl|l)$|^\d+\/\d+$|^x?\d+x?$/u;

type Shape = { product: Product; core: string; generic: string | null; head: Set<string>; words: Set<string>; sizes: Set<string> };

function shapeOf(product: Product): Shape {
	const core = receiptSearchName(product.name);
	const locale = isProductNameLocale(product.nameLocale) ? product.nameLocale : 'en';
	const generic = genericProductNames(core, locale);
	const raw = normalizeProductText(product.name.replace(/(\d),(\d)/gu, '$1.$2')).split(' ');
	return {
		product, core: catalogNameKey(core),
		generic: generic ? normalizeProductText(generic.en) : null,
		head: new Set(generic ? Object.values(generic).flatMap(name => normalizeProductText(name).split(' ')) : []),
		words: new Set(normalizeProductText(core).split(' ').filter(word => word.length > 1)),
		sizes: new Set(raw.filter(word => SIZE.test(word) && /\d/u.test(word)))
	};
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(value => b.has(value));
/** Two sizes printed on both names and not the same: two products (500 g and 1 kg). */
const sizesDiffer = (a: Shape, b: Shape) => a.sizes.size > 0 && b.sizes.size > 0 && !sameSet(a.sizes, b.sizes);
const variantBetween = (a: Set<string>, b: Set<string>) => [...a, ...b].some(word => VARIANT_WORDS.has(word) && !(a.has(word) && b.has(word)));

/** Why two products look like one, or null when they do not (or are variants of each other). */
export function mergeReason(a: Shape, b: Shape): MergeReason | null {
	if (sizesDiffer(a, b) || variantBetween(a.words, b.words)) return null;
	if (a.core && a.core === b.core) return 'same_name';
	if (a.generic && a.generic === b.generic) {
		// The words beside the product itself ("GRAPPE", "CERISES"): on one side only, or the same.
		const extraA = new Set([...a.words].filter(word => !a.head.has(word)));
		const extraB = new Set([...b.words].filter(word => !b.head.has(word)));
		if (!extraA.size || !extraB.size || sameSet(extraA, extraB)) return 'dictionary';
		return null;
	}
	if (a.words.size >= 2 && b.words.size >= 2) {
		const common = [...a.words].filter(word => b.words.has(word)).length;
		if (common / (a.words.size + b.words.size - common) >= WORD_LIKENESS) return 'similar_words';
	}
	return null;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Pairs of the user's products that look like one, without the pairs the user rejected. */
export function mergeSuggestions(tx: Tx, userId: string): MergeSuggestion[] {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const rejected = new Set((tx.select().from(shoppingProductMergeRejections).where(eq(shoppingProductMergeRejections.userId, userId)).all() as Array<{ productA: string; productB: string }>)
		.map(row => pairKey(row.productA, row.productB)));
	const shapes = products.map(shapeOf);
	// Only names that share a cleaned name, a dictionary entry or a word are compared.
	const buckets = new Map<string, Shape[]>();
	const add = (key: string, shape: Shape) => { const list = buckets.get(key) ?? []; list.push(shape); buckets.set(key, list); };
	shapes.forEach((shape, index) => {
		if (shape.core) add(`c:${shape.core}`, shape);
		if (shape.generic) add(`g:${shape.generic}`, shape);
		if (index < MAX_WORD_COMPARED) for (const word of shape.words) add(`w:${word}`, shape);
	});
	const seen = new Set<string>();
	const found: Array<MergeSuggestion & { rank: number }> = [];
	const rank: Record<MergeReason, number> = { same_name: 0, dictionary: 1, similar_words: 2 };
	for (const list of buckets.values()) {
		if (list.length < 2 || list.length > 200) continue;
		for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
			const [a, b] = [list[i], list[j]];
			const key = pairKey(a.product.id, b.product.id);
			if (a.product.id === b.product.id || seen.has(key) || rejected.has(key)) continue;
			seen.add(key);
			const reason = mergeReason(a, b);
			if (!reason) continue;
			const [first, second] = a.product.id < b.product.id ? [a.product, b.product] : [b.product, a.product];
			found.push({ a: { id: first.id, name: first.name }, b: { id: second.id, name: second.name }, reason, rank: rank[reason] });
		}
	}
	return found.sort((x, y) => x.rank - y.rank || x.a.name.localeCompare(y.a.name)).slice(0, MAX_MERGE_SUGGESTIONS).map(({ rank: _rank, ...rest }) => rest);
}

/** Remembers that two of the user's products are different, so the pair is never suggested again. */
export function rejectMergeSuggestion(tx: Tx, userId: string, first: string, second: string, now = Date.now()): boolean {
	if (first === second) return false;
	const [productA, productB] = first < second ? [first, second] : [second, first];
	const own = (id: string) => tx.select({ id: shoppingProducts.id }).from(shoppingProducts).where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, userId))).get();
	if (!own(productA) || !own(productB)) return false;
	tx.insert(shoppingProductMergeRejections).values({ userId, productA, productB, createdAt: now }).onConflictDoNothing().run();
	return true;
}

/** The check for every user with products (the 24-hour background run); returns the names written. */
export function reviewAllCatalogs(tx: Tx, now = Date.now()): number {
	const owners = [...new Set((tx.select({ userId: shoppingProducts.userId }).from(shoppingProducts).all() as Array<{ userId: string }>).map(row => row.userId))];
	return owners.reduce((sum, userId) => sum + fillMissingNames(tx, userId, now) + fillMissingCategories(tx, userId), 0);
}

