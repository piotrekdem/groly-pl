import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingProductBarcodes } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';

export const POST: RequestHandler = async (event) => {
 const { error, user } = authGuard(event);
 if (error) return error;
 const body = await event.request.json().catch(() => null);
 const productId = typeof body?.productId === 'string' ? body.productId : '';
 const barcode = typeof body?.barcode === 'string' ? body.barcode.trim() : '';
 if (!productId || !/^\d{8,14}$/.test(barcode)) return Response.json({ error: 'Invalid product or barcode' }, { status: 400 });
 const product = db.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).get();
 if (!product) return Response.json({ error: 'Product not found' }, { status: 404 });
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
 if (!result) return Response.json({ error: 'This barcode is already assigned to another product' }, { status: 409 });
 return Response.json({ ok: true, barcode });
};
