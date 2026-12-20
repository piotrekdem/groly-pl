// Merging two products of one user: prices, barcodes, shop article codes, names (with
// the names printed on receipts) and a category the user chose move to the target;
// the source is deleted. Used by the merge of one product, "Scal wybrane" and
// "Scal wszystkie pewne". Every query is limited to the given userId.
import { generateId } from '#lib/auth';
import { shoppingPriceObservations, shoppingProductBarcodes, shoppingProducts, shoppingStoreItemCodes } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { mergeProductNames } from '#lib/server/shoppingProductNames';

type Tx = any;

/** A barcode of the source belongs to a third product: nothing is merged. */
export class MergeConflict extends Error {
	constructor() { super('BARCODE_CONFLICT'); }
}

export type MergeResult = { id: string; name: string; movedBarcodes: number };

/** Merges source into target; null when either is not the user's. Throws MergeConflict. */
export function mergeProductInto(tx: Tx, userId: string, sourceId: string, targetId: string): MergeResult | null {
	if (sourceId === targetId) return null;
	const source = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, sourceId), eq(shoppingProducts.userId, userId))).get();
	const target = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, targetId), eq(shoppingProducts.userId, userId))).get();
	if (!source || !target) return null;
	const sourceCodes = tx.select().from(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.productId, sourceId), eq(shoppingProductBarcodes.userId, userId))).all() as Array<{ barcode: string }>;
	const codes = [...new Set([...sourceCodes.map(row => row.barcode), ...(source.barcode ? [source.barcode] : [])])];
	for (const barcode of codes) {
		const owner = tx.select().from(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.userId, userId), eq(shoppingProductBarcodes.barcode, barcode))).get();
		const legacyOwner = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, userId), eq(shoppingProducts.barcode, barcode))).get();
		if ((owner && owner.productId !== sourceId && owner.productId !== targetId) ||
			(legacyOwner && legacyOwner.id !== sourceId && legacyOwner.id !== targetId)) throw new MergeConflict();
		if (!owner) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId, productId: targetId, barcode, createdAt: Date.now() }).run();
		else if (owner.productId === sourceId) tx.update(shoppingProductBarcodes).set({ productId: targetId }).where(eq(shoppingProductBarcodes.id, owner.id)).run();
	}
	// Shop article codes follow the product they name.
	tx.update(shoppingStoreItemCodes).set({ productId: targetId }).where(and(eq(shoppingStoreItemCodes.productId, sourceId), eq(shoppingStoreItemCodes.userId, userId))).run();
	tx.update(shoppingPriceObservations).set({ productId: targetId }).where(and(eq(shoppingPriceObservations.productId, sourceId), eq(shoppingPriceObservations.userId, userId))).run();
	tx.delete(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.productId, sourceId), eq(shoppingProductBarcodes.userId, userId))).run();
	// A category the user chose on the source survives, unless the target has its own.
	if (source.categorySource === 'manual' && target.categorySource !== 'manual') {
		tx.update(shoppingProducts).set({ category: source.category, categorySource: 'manual' }).where(and(eq(shoppingProducts.id, targetId), eq(shoppingProducts.userId, userId))).run();
	}
	mergeProductNames(tx, userId, source, target);
	tx.update(shoppingProducts).set({ barcode: null, updatedAt: Date.now() }).where(eq(shoppingProducts.id, sourceId)).run();
	tx.delete(shoppingProducts).where(and(eq(shoppingProducts.id, sourceId), eq(shoppingProducts.userId, userId))).run();
	return { id: targetId, name: target.name, movedBarcodes: codes.length };
}
