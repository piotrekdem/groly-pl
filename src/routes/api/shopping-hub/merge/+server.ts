import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingProductBarcodes, shoppingStoreItemCodes } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';
import { mergeProductNames } from '#lib/server/shoppingProductNames';

export const POST: RequestHandler = async (event) => {
 const { error, user } = authGuard(event);
 if (error) return error;
 const body = await event.request.json().catch(() => null);
 const sourceId = typeof body?.sourceId === 'string' ? body.sourceId : '';
 const targetId = typeof body?.targetId === 'string' ? body.targetId : '';
 if (!sourceId || !targetId) return shoppingError('invalid_request', 400);
 if (sourceId === targetId) return shoppingError('merge_same_product', 400);
 let result: { id: string; name: string; movedBarcodes: number } | null;
 try {
  result = db.transaction(tx => {
  const source = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, sourceId), eq(shoppingProducts.userId, user!.id))).get();
  const target = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, targetId), eq(shoppingProducts.userId, user!.id))).get();
  if (!source || !target) return null;
  const sourceCodes = tx.select().from(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.productId, sourceId), eq(shoppingProductBarcodes.userId, user!.id))).all();
  const codes = [...new Set([...sourceCodes.map(row => row.barcode), ...(source.barcode ? [source.barcode] : [])])];
  for (const barcode of codes) {
   const owner = tx.select().from(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.userId, user!.id), eq(shoppingProductBarcodes.barcode, barcode))).get();
   const legacyOwner = tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, user!.id), eq(shoppingProducts.barcode, barcode))).get();
   if ((owner && owner.productId !== sourceId && owner.productId !== targetId) ||
    (legacyOwner && legacyOwner.id !== sourceId && legacyOwner.id !== targetId)) throw new Error('BARCODE_CONFLICT');
   if (!owner) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: targetId, barcode, createdAt: Date.now() }).run();
   else if (owner.productId === sourceId) tx.update(shoppingProductBarcodes).set({ productId: targetId }).where(eq(shoppingProductBarcodes.id, owner.id)).run();
  }
  // Shop article codes follow the product they name.
  tx.update(shoppingStoreItemCodes).set({ productId: targetId }).where(and(eq(shoppingStoreItemCodes.productId, sourceId), eq(shoppingStoreItemCodes.userId, user!.id))).run();
  tx.update(shoppingPriceObservations).set({ productId: targetId }).where(and(eq(shoppingPriceObservations.productId, sourceId), eq(shoppingPriceObservations.userId, user!.id))).run();
  tx.delete(shoppingProductBarcodes).where(and(eq(shoppingProductBarcodes.productId, sourceId), eq(shoppingProductBarcodes.userId, user!.id))).run();
  mergeProductNames(tx, user!.id, source, target);
  tx.update(shoppingProducts).set({ barcode: null, updatedAt: Date.now() }).where(eq(shoppingProducts.id, sourceId)).run();
  tx.delete(shoppingProducts).where(and(eq(shoppingProducts.id, sourceId), eq(shoppingProducts.userId, user!.id))).run();
  return { id: targetId, name: target.name, movedBarcodes: codes.length };
  });
 } catch (error) {
  if (error instanceof Error && error.message === 'BARCODE_CONFLICT') {
   return shoppingError('barcode_conflict', 409);
  }
  throw error;
 }
 if (!result) return shoppingError('product_not_found', 404);
 return Response.json({ ok: true, ...result });
};
