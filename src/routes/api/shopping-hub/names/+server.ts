import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { and, eq, ne } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';
import { catalogEntries, findNameConflict, isProductNameLocale, namesByProduct, setManualName, syncAutomaticNames, toNameDtos } from '#lib/server/shoppingProductNames';
import { PRODUCT_NAME_LOCALES, type ProductNameLocale } from '#lib/productNames/dictionary';
import { fillTranslations } from '#lib/server/productTranslations';
import { translatorFor } from '#lib/server/translationEngine';

async function readBody(event: Parameters<RequestHandler>[0]) {
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	return body as Record<string, unknown>;
}

function ownProduct(userId: string, productId: string) {
	return db.select().from(shoppingProducts).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, userId))).get();
}

function namesResponse(userId: string, productId: string, baseName?: string) {
	return Response.json({ ok: true, productId, ...(baseName ? { name: baseName } : {}), names: toNameDtos(namesByProduct(db, [userId], [productId]).get(productId)) });
}

// PUT { productId, locale, name }: a name typed by the user (source "manual").
// It is kept when the base name changes later. In the product's base language it
// renames the product itself, so every one of the four languages can be corrected.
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
	const entries = catalogEntries(db, user!.id, productId);
	const duplicate = findNameConflict(entries, name, product);
	if (duplicate) return shoppingError('duplicate_product_name', 409, { productId: duplicate.id, productName: duplicate.name });
	if (body.locale === product.nameLocale) {
		// The base language: the product's own name changes (same row, same prices and
		// codes); the automatic names of the other languages follow it.
		const now = Date.now();
		db.transaction(tx => {
			tx.update(shoppingProducts).set({ name, updatedAt: now }).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).run();
			syncAutomaticNames(tx, user!.id, { ...product, name, updatedAt: now }, { entries, now });
		});
		return namesResponse(user!.id, productId, name);
	}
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

// PATCH { productId, names: { pl?, fr?, en?, de? } }: the one "Zapisz" of the four
// languages. Only the sent languages change: a name is stored as typed (in the base
// language it renames the product), an empty one drops the user's name so the automatic
// one comes back. Every name is checked before anything is written.
export const PATCH: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await readBody(event);
	if (!body) return shoppingError('invalid_request', 400);
	const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
	const sent = body.names && typeof body.names === 'object' && !Array.isArray(body.names) ? body.names as Record<string, unknown> : null;
	if (!productId || !sent || !Object.keys(sent).length) return shoppingError('invalid_request', 400);
	if (!Object.keys(sent).every(isProductNameLocale)) return shoppingError('invalid_name_locale', 400);
	const product = ownProduct(user!.id, productId);
	if (!product) return shoppingError('product_not_found', 404);
	const changes: Array<{ locale: ProductNameLocale; name: string | null }> = [];
	for (const locale of PRODUCT_NAME_LOCALES) {
		if (!(locale in sent)) continue;
		const value = sent[locale];
		if (value !== null && typeof value !== 'string') return shoppingError('invalid_product', 400);
		const name = (value ?? '').trim();
		if (name.length > 160) return shoppingError('invalid_product', 400);
		// The base name cannot be emptied: the field keeps the product's name.
		if (!name && locale === product.nameLocale) continue;
		changes.push({ locale, name: name || null });
	}
	const entries = catalogEntries(db, user!.id, productId);
	for (const change of changes) {
		const duplicate = change.name ? findNameConflict(entries, change.name, product) : undefined;
		if (duplicate) return shoppingError('duplicate_product_name', 409, { productId: duplicate.id, productName: duplicate.name, locale: change.locale });
	}
	const now = Date.now();
	let baseName: string | undefined;
	db.transaction(tx => {
		let current = product;
		for (const change of changes) {
			if (change.locale === current.nameLocale && change.name) {
				tx.update(shoppingProducts).set({ name: change.name, updatedAt: now }).where(and(eq(shoppingProducts.id, productId), eq(shoppingProducts.userId, user!.id))).run();
				current = { ...current, name: change.name, updatedAt: now };
				baseName = change.name;
			} else if (change.name) {
				setManualName(tx, user!.id, productId, change.locale, change.name, now);
			} else {
				tx.delete(shoppingProductNames).where(and(
					eq(shoppingProductNames.productId, productId), eq(shoppingProductNames.userId, user!.id), eq(shoppingProductNames.locale, change.locale),
					ne(shoppingProductNames.source, 'receipt')
				)).run();
			}
		}
		syncAutomaticNames(tx, user!.id, current, { entries, now });
	});
	return namesResponse(user!.id, productId, baseName);
};

// POST { action: 'fill', locale, productId? }: "Uzupełnij brakujące tłumaczenia" (see fillTranslations).
export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await readBody(event);
	if (!body) return shoppingError('invalid_request', 400);
	return fillTranslations(db, user!.id, body, translatorFor(db, user!.id));
};
