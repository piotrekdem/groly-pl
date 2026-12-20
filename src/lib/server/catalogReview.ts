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
import { shoppingPriceObservations, shoppingProductMergeRejections, shoppingProductNames, shoppingProducts, shoppingStoreItemCodes } from '#lib/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { DICTIONARY_VERSION, PRODUCT_NAME_LOCALES } from '#lib/productNames/dictionary';
import { receiptSearchName } from '#lib/productNames/receiptName';
import { automaticProductNames, genericProductNames } from '#lib/productNames/translate';
import { normalizeProductText } from '#lib/productText';
import { catalogEntries, findNameConflict, isProductNameLocale, namesByProduct, refreshAutoCategory } from '#lib/server/shoppingProductNames';
import { MergeConflict, mergeProductInto } from '#lib/server/productMerge';
import { catalogNameKey, normalizeShoppingProductName } from '#lib/shoppingVoiceParser';

type Tx = any;
type Product = typeof shoppingProducts.$inferSelect;

export const CATALOG_REVIEW_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Suggestions shown at most, the strongest first. */
export const MAX_MERGE_SUGGESTIONS = 30;
/** Products looked at for word likeness (the other rules have no limit). */
const MAX_WORD_COMPARED = 3000;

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

export type MergeReason = 'same_name' | 'dictionary' | 'same_stem' | 'receipt_alias' | 'store_code' | 'similar_words' | 'other_size';
/** high: one product for sure, merged by "Scal wszystkie pewne"; medium: worth a look, merged only one by one. */
export type MergeConfidence = 'high' | 'medium';
export type MergeSuggestion = { a: { id: string; name: string }; b: { id: string; name: string }; reason: MergeReason; confidence: MergeConfidence };
/** Share of common word stems for a medium suggestion. */
export const MEDIUM_LIKENESS = 0.45;

/** Flavours, colours, kinds and salt or fat levels that make two otherwise equal names two products. */
const VARIANT_WORDS = new Set(('vanille vanilla wanilia waniliowy waniliowa chocolat chocolate czekolada czekoladowy czekoladowa schoko schokolade '
	+ 'fraise strawberry truskawka truskawkowy truskawkowa erdbeere framboise raspberry malina malinowy himbeere citron lemon cytryna cytrynowy zitrone '
	+ 'nature naturalny naturalna natur plain light lekki zero bio eko sans bez ohne without avec z mit with '
	+ 'sale salee sales salted gesalzen slone solone solony solona salone niesolone unsalted ungesalzen doux demi '
	+ 'cerise cerises cherry koktajlowe koktajlowy koktajlowa cocktail kirsch '
	+ 'lactose laktozy laktoza laktosefrei laktose lactosefree allege allegee ecreme entier odtluszczone chude pelne '
	+ 'rouge red czerwony czerwona rot blanc white bialy biala weiss noir black czarny czarna schwarz vert green zielony zielona gruen jaune yellow zolty gelb').split(' '));
/** A size or pack: 500g, 1,5l, 4x125g, 33cl, 1/2. */
const SIZE = /^(?:\d+x)?\d+(?:[.,]\d+)?(?:g|gr|kg|ml|cl|l)$|^\d+\/\d+$|^x?\d+x?$/u;
/** Simple plural and case endings: "tomates" and "tomate", "pomidory" and "pomidor". */
const ENDINGS = ['ies', 'es', 'en', 's', 'y', 'i', 'a', 'e', 'o'];

/** The word without a simple ending, when at least 4 letters stay. */
export function wordStem(word: string): string {
	for (const ending of ENDINGS) if (word.endsWith(ending) && word.length - ending.length >= 4) return word.slice(0, -ending.length);
	return word;
}

type Shape = {
	product: Product; core: string; generic: string | null; head: Set<string>; words: Set<string>; sizes: Set<string>;
	stems: Set<string>; stemKey: string; aliases: Set<string>; codes: Set<string>;
};
export type ShapeExtras = { receiptNames?: string[]; codes?: string[] };

export function shapeOf(product: Product, extras: ShapeExtras = {}): Shape {
	const core = receiptSearchName(product.name);
	const locale = isProductNameLocale(product.nameLocale) ? product.nameLocale : 'en';
	const generic = genericProductNames(core, locale);
	const raw = normalizeProductText(product.name.replace(/(\d),(\d)/gu, '$1.$2')).split(' ');
	const words = new Set(normalizeProductText(core).split(' ').filter(word => word.length > 1 && !/^\d+$/u.test(word)));
	const stems = new Set([...words].map(wordStem));
	return {
		product, core: catalogNameKey(core),
		generic: generic ? normalizeProductText(generic.en) : null,
		head: new Set(generic ? Object.values(generic).flatMap(name => normalizeProductText(name).split(' ')) : []),
		words,
		sizes: new Set(raw.filter(word => SIZE.test(word) && /\d/u.test(word))),
		stems, stemKey: [...stems].sort().join(' '),
		aliases: new Set((extras.receiptNames ?? []).map(name => catalogNameKey(receiptSearchName(name))).filter(Boolean)),
		codes: new Set((extras.codes ?? []).filter(code => code.length >= 5))
	};
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every(value => b.has(value));
/** Two sizes printed on both names and not the same: other sizes of one product (500 g and 1 kg). */
const sizesDiffer = (a: Shape, b: Shape) => a.sizes.size > 0 && b.sizes.size > 0 && !sameSet(a.sizes, b.sizes);
/** A variant word (salted, vanilla, zero, red…) on one side only, or two different ones. */
const variantBetween = (a: Set<string>, b: Set<string>) => [...a, ...b].some(word => VARIANT_WORDS.has(word) && !(a.has(word) && b.has(word)));
const intersects = (a: Set<string>, b: Set<string>) => [...a].some(value => b.has(value));

/** The sure reasons, without looking at sizes. */
function sureReason(a: Shape, b: Shape): MergeReason | null {
	if (a.core && a.core === b.core) return 'same_name';
	if (a.generic && a.generic === b.generic) {
		// The words beside the product itself ("GRAPPE", "CERISES"): on one side only, or the same.
		const extraA = new Set([...a.words].filter(word => !a.head.has(word)));
		const extraB = new Set([...b.words].filter(word => !b.head.has(word)));
		if (!extraA.size || !extraB.size || sameSet(extraA, extraB)) return 'dictionary';
	}
	if (a.stemKey && a.stemKey === b.stemKey) return 'same_stem';
	if (intersects(a.aliases, b.aliases) || (a.core && b.aliases.has(a.core)) || (b.core && a.aliases.has(b.core))) return 'receipt_alias';
	if (intersects(a.codes, b.codes)) return 'store_code';
	return null;
}

/** A shop abbreviation ("TOM" for "tomate", "CONC" for "concentré"): a prefix of at least 3 letters. */
const abbreviates = (short: string, long: string) => short.length >= 3 && short.length < long.length && long.startsWith(short);

/** Why two products look like one, and how sure that is; null for variants and unrelated products. */
export function mergeReason(a: Shape, b: Shape): { reason: MergeReason; confidence: MergeConfidence } | null {
	if (variantBetween(a.words, b.words)) return null;
	const sure = sureReason(a, b);
	if (sure) return sizesDiffer(a, b) ? { reason: 'other_size', confidence: 'medium' } : { reason: sure, confidence: 'high' };
	const common = [...a.stems].filter(stem => b.stems.has(stem));
	if (!common.some(stem => stem.length >= 4)) return null;
	const likeness = common.length / (a.stems.size + b.stems.size - common.length);
	// Every other word of one name abbreviates a word of the other: "CONC TOM" and "concentré de tomates".
	const rest = (x: Set<string>, y: Set<string>) => [...x].filter(stem => !y.has(stem));
	const abbreviated = (x: Set<string>, y: Set<string>) => {
		const left = rest(x, y);
		return left.length > 0 && left.every(stem => rest(y, x).some(other => abbreviates(stem, other)));
	};
	if (likeness >= MEDIUM_LIKENESS || abbreviated(a.stems, b.stems) || abbreviated(b.stems, a.stems)) {
		return { reason: sizesDiffer(a, b) ? 'other_size' : 'similar_words', confidence: 'medium' };
	}
	return null;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** All pairs of the user's products that look like one, without the pairs the user rejected; sure ones first. */
export function allMergeSuggestions(tx: Tx, userId: string): MergeSuggestion[] {
	const products: Product[] = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const rejected = new Set((tx.select().from(shoppingProductMergeRejections).where(eq(shoppingProductMergeRejections.userId, userId)).all() as Array<{ productA: string; productB: string }>)
		.map(row => pairKey(row.productA, row.productB)));
	const printed = namesByProduct(tx, [userId], undefined, { receiptNames: true });
	const codes = new Map<string, string[]>();
	for (const row of tx.select().from(shoppingStoreItemCodes).where(eq(shoppingStoreItemCodes.userId, userId)).all() as Array<{ productId: string; code: string }>) {
		codes.set(row.productId, [...(codes.get(row.productId) ?? []), row.code]);
	}
	const shapes = products.map(product => shapeOf(product, {
		receiptNames: (printed.get(product.id) ?? []).filter(row => row.source === 'receipt').map(row => row.name),
		codes: codes.get(product.id)
	}));
	// Only names that share a cleaned name, a dictionary entry, a stem, an alias or a code are compared.
	const buckets = new Map<string, Shape[]>();
	const add = (key: string, shape: Shape) => { const list = buckets.get(key) ?? []; list.push(shape); buckets.set(key, list); };
	shapes.forEach((shape, index) => {
		if (shape.core) add(`c:${shape.core}`, shape);
		if (shape.generic) add(`g:${shape.generic}`, shape);
		for (const alias of shape.aliases) add(`c:${alias}`, shape);
		for (const code of shape.codes) add(`k:${code}`, shape);
		if (index < MAX_WORD_COMPARED) for (const stem of shape.stems) if (stem.length >= 4) add(`w:${stem}`, shape);
	});
	const seen = new Set<string>();
	const found: Array<MergeSuggestion & { rank: number }> = [];
	const rank: Record<MergeReason, number> = { same_name: 0, dictionary: 1, receipt_alias: 2, store_code: 3, same_stem: 4, other_size: 5, similar_words: 6 };
	for (const list of buckets.values()) {
		if (list.length < 2 || list.length > 200) continue;
		for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
			const [a, b] = [list[i], list[j]];
			const key = pairKey(a.product.id, b.product.id);
			if (a.product.id === b.product.id || seen.has(key) || rejected.has(key)) continue;
			seen.add(key);
			const match = mergeReason(a, b);
			if (!match) continue;
			const [first, second] = a.product.id < b.product.id ? [a.product, b.product] : [b.product, a.product];
			found.push({ a: { id: first.id, name: first.name }, b: { id: second.id, name: second.name }, ...match, rank: (match.confidence === 'high' ? 0 : 10) + rank[match.reason] });
		}
	}
	return found.sort((x, y) => x.rank - y.rank || x.a.name.localeCompare(y.a.name) || x.b.name.localeCompare(y.b.name)).map(({ rank: _rank, ...rest }) => rest);
}

/** The suggestions shown, the strongest first. */
export function mergeSuggestions(tx: Tx, userId: string): MergeSuggestion[] {
	return allMergeSuggestions(tx, userId).slice(0, MAX_MERGE_SUGGESTIONS);
}

/** Price observations per product of the user: the merge keeps the product with the longer history. */
export function priceHistoryCounts(tx: Tx, userId: string): Map<string, number> {
	const rows = tx.select({ productId: shoppingPriceObservations.productId, n: sql<number>`count(*)` }).from(shoppingPriceObservations)
		.where(eq(shoppingPriceObservations.userId, userId)).groupBy(shoppingPriceObservations.productId).all() as Array<{ productId: string; n: number }>;
	return new Map(rows.map(row => [row.productId, Number(row.n)]));
}

/**
 * "Scal wszystkie pewne": merges every sure (high) pair with the usual merge, into
 * the product with the longer price history. A pair whose product was already merged
 * away in this run (A–B, then B–C) or whose merge would clash (a barcode of a third
 * product) is skipped; the next check suggests what is left.
 */
export function mergeSurePairs(tx: Tx, userId: string): { merged: number; skipped: number } {
	const pairs = allMergeSuggestions(tx, userId).filter(pair => pair.confidence === 'high');
	const history = priceHistoryCounts(tx, userId);
	const gone = new Set<string>();
	let merged = 0;
	let skipped = 0;
	for (const pair of pairs) {
		if (gone.has(pair.a.id) || gone.has(pair.b.id)) { skipped++; continue; }
		const [targetId, sourceId] = (history.get(pair.b.id) ?? 0) > (history.get(pair.a.id) ?? 0) ? [pair.b.id, pair.a.id] : [pair.a.id, pair.b.id];
		try {
			const done = tx.transaction((inner: Tx) => mergeProductInto(inner, userId, sourceId, targetId));
			if (!done) { skipped++; continue; }
			gone.add(sourceId);
			history.set(targetId, (history.get(targetId) ?? 0) + (history.get(sourceId) ?? 0));
			merged++;
		} catch (error) {
			if (!(error instanceof MergeConflict)) throw error;
			skipped++;
		}
	}
	return { merged, skipped };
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

