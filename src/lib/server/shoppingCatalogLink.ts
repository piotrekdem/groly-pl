// Links shopping-list entries to the user's own product catalog. A list entry
// whose product is not in the catalog yet becomes a permanent catalog product;
// a confident match reuses the existing product; an uncertain one is left for
// the user to decide. Only the requester's own catalog (userId) is read or written.
import { db } from '#lib/db';
import { shoppingProducts } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { generateId } from '#lib/auth';
import { catalogNameKey } from '#lib/shoppingVoiceParser';
import { parseListQuantity } from '#lib/shoppingQuantity';
import { normalizeProductText } from '#lib/productText';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { catalogEntries, syncAutomaticNames, type CatalogEntry } from '#lib/server/shoppingProductNames';
import { matchCatalog } from '#lib/server/catalogMatch';
import type { ProductNameLocale } from '#lib/productNames/dictionary';

import type { CatalogCandidate, CatalogCheck, CatalogDecision, CatalogLinkResult } from '#lib/catalogLink';

type Product = typeof shoppingProducts.$inferSelect;
export type { CatalogCandidate, CatalogCheck };

/** Candidates offered when the name only resembles catalog products. */
export const MAX_CATALOG_CANDIDATES = 3;
export const CATALOG_NAME_MAX = 160;

/** A list name as a catalog name: trimmed, single spaces. Quantities are cut by the list parser. */
export function cleanCatalogName(name: string): string {
	return name.replace(/\s+/gu, ' ').trim();
}

const tokensOf = (value: string) => new Set(normalizeProductText(value).split(' ').filter(token => token.length > 1));
const candidate = (product: Product): CatalogCandidate => ({ id: product.id, name: product.name });

/**
 * - exact: the same name as a product's base or alternative name (any language,
 *   word order and Polish inflection ignored);
 * - similar: the careful matcher or a shared-words match finds a product, but not
 *   by the same name, so it is never merged without asking;
 * - none: nothing alike.
 * The lookup is the one receipt lines use (`matchCatalog`), in `locale` for the dictionary.
 */
export function checkCatalog(userId: string, name: string, entries: CatalogEntry[] = catalogEntries(db, userId), locale: ProductNameLocale | null = null): CatalogCheck {
	const clean = cleanCatalogName(name);
	const key = catalogNameKey(clean);
	if (!key) return { state: 'none' };
	const exact = entries.find(entry => catalogNameKey(entry.name) === key);
	if (exact) return { state: 'exact', product: candidate(exact.product) };

	const found = new Map<string, Product>();
	// The shared catalog match a receipt line goes through (tolerant matcher, the name
	// without sizes, the PL/FR/EN/DE dictionary): offered first, never linked unasked.
	const shared = matchCatalog(db, userId, { name: clean, locale }, entries).product;
	if (shared) found.set(shared.id, shared);
	const fuzzy = findMatchingShoppingProduct(entries, { name: clean, brand: null, unit: null, barcode: null });
	if (fuzzy) found.set(fuzzy.product.id, fuzzy.product);
	// Partial likeness: every word of one name is in the other ("mleko" / "mleko kokosowe").
	const words = tokensOf(clean);
	if (words.size) {
		for (const entry of entries) {
			if (found.size >= MAX_CATALOG_CANDIDATES) break;
			if (found.has(entry.product.id)) continue;
			const other = tokensOf(entry.name);
			if (!other.size) continue;
			const [small, large] = words.size <= other.size ? [words, other] : [other, words];
			if ([...small].every(word => large.has(word))) found.set(entry.product.id, entry.product);
		}
	}
	return found.size ? { state: 'similar', candidates: [...found.values()].slice(0, MAX_CATALOG_CANDIDATES).map(candidate) } : { state: 'none' };
}

/** Unit worth keeping on a new product: kg for weighed and l for poured entries, nothing for pieces. */
export function catalogUnitFor(quantityInfo: string | null | undefined): string | null {
	const quantity = parseListQuantity(quantityInfo);
	return quantity?.base === 'g' ? 'kg' : quantity?.base === 'ml' ? 'l' : null;
}

export type LinkResult = CatalogLinkResult;

/**
 * Makes sure a list entry has its catalog product.
 * - decision 'auto': reuse an exact match, create when nothing is alike, and
 *   return the candidates (writing nothing) when something only resembles it;
 * - decision 'new': the user chose a new product; only an exact name reuses one;
 * - decision { productId }: the user chose one of their own products.
 * A product created meanwhile under the same name is reused, never duplicated.
 */
export function linkCatalogProduct(userId: string, input: { name: string; quantityInfo?: string | null; locale: ProductNameLocale; decision: CatalogDecision }, now = Date.now()): LinkResult | null {
	if (typeof input.decision === 'object') {
		const chosen = db.select().from(shoppingProducts)
			.where(and(eq(shoppingProducts.id, input.decision.productId), eq(shoppingProducts.userId, userId))).get();
		return chosen ? { state: 'linked', product: candidate(chosen), created: false } : null;
	}
	const name = cleanCatalogName(input.name);
	const decision = input.decision;
	return db.transaction(tx => {
		const entries = catalogEntries(tx, userId);
		const check = checkCatalog(userId, name, entries, input.locale);
		if (check.state === 'exact') return { state: 'linked', product: check.product, created: false } as const;
		if (check.state === 'similar' && decision === 'auto') return { state: 'similar', candidates: check.candidates, created: false } as const;
		const product: Product = {
			id: generateId(16), userId, name, nameLocale: input.locale, brand: null, barcode: null,
			unit: catalogUnitFor(input.quantityInfo), createdAt: now, updatedAt: now, category: null, categorySource: null
		};
		tx.insert(shoppingProducts).values(product).run();
		// Automatic names in the other app languages (local dictionary, source "auto").
		syncAutomaticNames(tx, userId, product, { rows: [], entries, now });
		return { state: 'created', product: candidate(product), created: true } as const;
	});
}
