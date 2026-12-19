// Store templates: how a store's receipt photos read best for one user, learnt from
// the receipts they confirmed (the layout strategy and the price column as fractions
// of the photo width). The next scan of that store uses it as a hint. Every query is
// limited to the given userId; templates are not exported and go with the account.
import { and, eq } from 'drizzle-orm';
import { generateId } from '#lib/auth';
import { receiptStoreTemplates } from '#lib/db/schema';
import { dictionaryKey } from '#lib/receipts/nameDictionary';
import type { ReceiptTemplate, ReadingStrategy } from '#lib/receipts/strategies';

type Tx = any;

const STRATEGIES: readonly ReadingStrategy[] = ['lines', 'price_column', 'records'];
const STORE_KEY_MAX = 100;

/** A layout sent back with a confirmed receipt: the template to learn for its store. */
export type StoreLayout = ReceiptTemplate & { storeKey: string };

/** Key of a store: its chain when known, otherwise the name read, in capitals without accents. */
export function templateKey(chain: string | null, name: string | null): string | null {
	const key = dictionaryKey(chain ?? name ?? '').slice(0, STORE_KEY_MAX);
	return key.length >= 2 ? key : null;
}

/** The layout of a save request, or null when absent or invalid (a bad layout never blocks the save). */
export function validateStoreLayout(value: unknown): StoreLayout | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	const storeKey = typeof input.storeKey === 'string' ? templateKey(null, input.storeKey) : null;
	if (!storeKey || !STRATEGIES.includes(input.strategy as ReadingStrategy)) return null;
	const fraction = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : null;
	let columnLeft = fraction(input.columnLeft);
	let columnRight = fraction(input.columnRight);
	if (columnLeft === null || columnRight === null || columnLeft >= columnRight) columnLeft = columnRight = null;
	return { storeKey, strategy: input.strategy as ReadingStrategy, columnLeft, columnRight };
}

/** The user's template for a store, if they confirmed a receipt of it before. */
export function findStoreTemplate(tx: Tx, userId: string, storeKey: string | null): ReceiptTemplate | null {
	if (!storeKey) return null;
	const row = tx.select().from(receiptStoreTemplates)
		.where(and(eq(receiptStoreTemplates.userId, userId), eq(receiptStoreTemplates.storeKey, storeKey))).get() as typeof receiptStoreTemplates.$inferSelect | undefined;
	return row ? { strategy: row.strategy, columnLeft: row.columnLeft, columnRight: row.columnRight } : null;
}

/**
 * Learns from a confirmed receipt: the same strategy again counts one more use and
 * takes the newest column; another strategy replaces the template and starts over.
 */
export function recordStoreTemplate(tx: Tx, userId: string, layout: StoreLayout, now = Date.now()): void {
	const existing = tx.select().from(receiptStoreTemplates)
		.where(and(eq(receiptStoreTemplates.userId, userId), eq(receiptStoreTemplates.storeKey, layout.storeKey))).get() as typeof receiptStoreTemplates.$inferSelect | undefined;
	const columns = { columnLeft: layout.columnLeft, columnRight: layout.columnRight };
	if (!existing) {
		tx.insert(receiptStoreTemplates).values({ id: generateId(16), userId, storeKey: layout.storeKey, strategy: layout.strategy, ...columns, uses: 1, updatedAt: now }).run();
		return;
	}
	const uses = existing.strategy === layout.strategy ? existing.uses + 1 : 1;
	tx.update(receiptStoreTemplates).set({ strategy: layout.strategy, ...columns, uses, updatedAt: now })
		.where(and(eq(receiptStoreTemplates.id, existing.id), eq(receiptStoreTemplates.userId, userId))).run();
}
