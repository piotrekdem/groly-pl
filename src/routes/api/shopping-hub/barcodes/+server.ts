import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingProductBarcodes } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';

export const POST: RequestHandler = async (event) => {
 const { error, user } = authGuard(event);
 if (error) return error;
 const body = await event.request.json().catch(() => null);
 const productId = typeof body?.productId === 'string' ? body.productId : '';
 const barcode = typeof body?.barcode === 'string' ? body.barcode.trim() : '';
 if (!productId) return shoppingError('invalid_request', 400);
 if (!/^\d{8,14}$/.test(barcode)) return shoppingError('invalid_barcode', 400);
 const product = db.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).get();
 if (!product) return shoppingError('product_not_found', 404);
 const result = db.transaction(tx => {
  const existing = tx.select().from(shoppingProductBarcodes)
   .where(and(eq(shoppingProductBarcodes.userId, user!.id), eq(shoppingProductBarcodes.barcode, barcode))).get();
  const legacyOwner = tx.select().from(shoppingProducts)
   .where(and(eq(shoppingProducts.userId, user!.id), eq(shoppingProducts.barcode, barcode))).get();
  if ((existing && existing.productId !== productId) || (legacyOwner && legacyOwner.id !== productId)) return false;
  if (!existing && product.barcode !== barcode) tx.insert(shoppingProductBarcodes).values({
   id: generateId(16), userId: user!.id, productId, barcode, createdAt: Date.now()
  }).run();
  return true;
 });
 if (!result) return shoppingError('barcode_conflict', 409);
 return Response.json({ ok: true, barcode });
};
