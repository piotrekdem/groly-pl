import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { and, eq, ne } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';
import { catalogEntries, findNameConflict, isProductNameLocale, namesByProduct, setManualName, syncAutomaticNames, toNameDtos } from '#lib/server/shoppingProductNames';

async function readBody(event: Parameters<RequestHandler>[0]) {
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	return body as Record<string, unknown>;
}

function ownProduct(userId: string, productId: string) {
	return db.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get();
}

function namesResponse(userId: string, productId: string) {
	return Response.json({ ok: true, productId, names: toNameDtos(namesByProduct(db, [userId], [productId]).get(productId)) });
}

// PUT { productId, locale, name }: a name typed by the user (source "manual").
// It is kept when the base name changes later.
export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await readBody(event);
	if (!body) return shoppingError('invalid_request', 400);
	const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	if (!productId) return shoppingError('invalid_request', 400);
	if (!isProductNameLocale(body.locale)) return shoppingError('invalid_name_locale', 400);
	if (!name || name.length > 160) return shoppingError('invalid_product', 400);
	const product = ownProduct(user!.id, productId);
	if (!product) return shoppingError('product_not_found', 404);
	// The base language is edited through the product itself.
	if (body.locale === product.nameLocale) return shoppingError('invalid_name_locale', 400);
	const duplicate = findNameConflict(catalogEntries(db, user!.id, productId), name, product);
	if (duplicate) return shoppingError('duplicate_product_name', 409, { productId: duplicate.id, productName: duplicate.name });
	setManualName(db, user!.id, productId, body.locale, name);
	return namesResponse(user!.id, productId);
};

// DELETE { productId, locale }: drops the user's name; the automatic one comes back
// when the dictionary knows the base name.
export const DELETE: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await readBody(event);
	if (!body) return shoppingError('invalid_request', 400);
	const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
	if (!productId) return shoppingError('invalid_request', 400);
	if (!isProductNameLocale(body.locale)) return shoppingError('invalid_name_locale', 400);
	const product = ownProduct(user!.id, productId);
	if (!product) return shoppingError('product_not_found', 404);
	const locale = body.locale;
	db.transaction(tx => {
		tx.delete(shoppingProductNames).where(and(
			eq(shoppingProductNames.productId, productId), eq(shoppingProductNames.userId, user!.id), eq(shoppingProductNames.locale, locale),
			ne(shoppingProductNames.source, 'receipt')
		)).run();
		syncAutomaticNames(tx, user!.id, product);
	});
	return namesResponse(user!.id, productId);
};
