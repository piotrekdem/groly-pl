import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProducts } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { isValidCategoryKey } from '#lib/categories';
import { shoppingError } from '#lib/shoppingErrors';
import { setProductCategory } from '#lib/server/shoppingProductNames';

// PUT { productId, category }: the user's category for an own catalog product
// (source "manual", never changed by the rules). `category: null` gives the
// product back to the local rules, which detect it again at once.
export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null) as { productId?: unknown; category?: unknown } | null;
	if (!body || typeof body !== 'object' || Array.isArray(body)) return shoppingError('invalid_request', 400);
	const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
	if (!productId) return shoppingError('invalid_request', 400);
	const category = body.category === null ? null : body.category;
	if (category !== null && !isValidCategoryKey(category)) return shoppingError('invalid_request', 400);
	const owned = db.select({ id: shoppingProducts.id }).from(shoppingProducts)
		.where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).get();
	if (!owned) return shoppingError('product_not_found', 404);
	db.transaction(tx => setProductCategory(tx, user!.id, productId, category));
	const product = db.select({ category: shoppingProducts.category, categorySource: shoppingProducts.categorySource }).from(shoppingProducts)
		.where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).get();
	return Response.json({ ok: true, productId, category: product?.category ?? null, categorySource: product?.categorySource ?? null });
};
