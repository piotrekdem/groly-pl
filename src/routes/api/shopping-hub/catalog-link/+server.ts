import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { CATALOG_NAME_MAX, checkCatalog, cleanCatalogName, linkCatalogProduct } from '#lib/server/shoppingCatalogLink';
import { isProductNameLocale, userProductLocale } from '#lib/server/shoppingProductNames';

// Shopping-list entries and the user's own product catalog.
// GET ?name=… : how a list name relates to the catalog (exact / similar / none); writes nothing.
// POST { name, quantityInfo?, locale?, decision?: 'auto' | 'new' | { productId } }:
//   links the entry to its catalog product, creating a permanent one when needed.

function readName(value: unknown): string | null {
	const name = typeof value === 'string' ? cleanCatalogName(value) : '';
	return name && name.length <= CATALOG_NAME_MAX ? name : null;
}

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const name = readName(event.url.searchParams.get('name'));
	if (!name) return shoppingError('invalid_product', 400);
	const lang = event.url.searchParams.get('locale');
	const locale = isProductNameLocale(lang) ? lang : userProductLocale(db, user!.id);
	return Response.json(checkCatalog(user!.id, name, undefined, locale), { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return shoppingError('invalid_request', 400);
	const name = readName(body.name);
	if (!name) return shoppingError('invalid_product', 400);
	if (body.quantityInfo != null && (typeof body.quantityInfo !== 'string' || body.quantityInfo.length > 80)) return shoppingError('invalid_request', 400);
	if (body.locale != null && !isProductNameLocale(body.locale)) return shoppingError('invalid_name_locale', 400);
	const rawDecision = body.decision ?? 'auto';
	const decision = rawDecision === 'auto' || rawDecision === 'new' ? rawDecision
		: rawDecision && typeof rawDecision === 'object' && typeof rawDecision.productId === 'string' && rawDecision.productId.trim()
			? { productId: rawDecision.productId.trim() } : null;
	if (!decision) return shoppingError('invalid_request', 400);
	const locale = isProductNameLocale(body.locale) ? body.locale : userProductLocale(db, user!.id);
	const result = linkCatalogProduct(user!.id, { name, quantityInfo: body.quantityInfo ?? null, locale, decision });
	if (!result) return shoppingError('product_not_found', 404);
	return Response.json(result, { status: result.state === 'created' ? 201 : 200 });
};
