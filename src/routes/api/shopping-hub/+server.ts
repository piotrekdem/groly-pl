import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts } from '#lib/db/schema';
import { and, desc, eq } from 'drizzle-orm';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const products = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).orderBy(shoppingProducts.name).all();
	const prices = db.select().from(shoppingPriceObservations).where(eq(shoppingPriceObservations.userId, user!.id)).orderBy(desc(shoppingPriceObservations.purchasedAt)).all();
	const receipts = db.select().from(shoppingReceipts).where(eq(shoppingReceipts.userId, user!.id)).orderBy(desc(shoppingReceipts.purchasedAt)).limit(8).all();
	const latestByProduct = new Map<string, typeof prices[number]>();
	for (const price of prices) if (!latestByProduct.has(price.productId)) latestByProduct.set(price.productId, price);
	return Response.json({
		products: products.map(product => ({ ...product, latestPrice: latestByProduct.get(product.id) ?? null })),
		receipts,
		stats: {
			productCount: products.length,
			priceCount: prices.length,
			receiptCount: db.select({ id: shoppingReceipts.id }).from(shoppingReceipts).where(eq(shoppingReceipts.userId, user!.id)).all().length
		}
	});
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json();
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const brand = typeof body.brand === 'string' ? body.brand.trim() || null : null;
	const barcode = typeof body.barcode === 'string' ? body.barcode.trim() || null : null;
	const unit = typeof body.unit === 'string' ? body.unit.trim() || null : null;
	if (!name || name.length > 160 || (barcode && !/^\d{8,14}$/.test(barcode))) {
		return Response.json({ error: 'Invalid product details' }, { status: 400 });
	}
	const ts = Date.now();
	const id = generateId(16);
	const created = db.insert(shoppingProducts).values({
		id, userId: user!.id, name, brand, barcode, unit, createdAt: ts, updatedAt: ts
	}).onConflictDoNothing().run();
	if (!created.changes) return Response.json({ error: 'Product could not be created' }, { status: 409 });
	return Response.json({ id, name, brand, barcode, unit, createdAt: ts, updatedAt: ts }, { status: 201 });
};
