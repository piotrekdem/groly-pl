import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProducts } from '#lib/db/schema';
import { inArray } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';
import { namesByProduct } from '#lib/server/shoppingProductNames';

const MAX_PRODUCTS = 5000;

// Product names in every language for showing shopping-list items in the
// viewer's language. Own catalog first, then catalogs of other users who share
// their catalog or prices with the viewer (participants of `listId`, or global).
// Only names and categories are returned: no ids, prices or owners.
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const loaded = loadSharingAccess(user!.id, (event.url.searchParams.get('listId') ?? '').trim());
	if (!loaded.ok) return shoppingError(loaded.code, loaded.status);
	const { access } = loaded;
	const others = [...access.usernameById.keys()].filter(ownerId => access.allowsProductName(ownerId));
	const owners = [user!.id, ...others];
	const products = db.select({ id: shoppingProducts.id, userId: shoppingProducts.userId, name: shoppingProducts.name, nameLocale: shoppingProducts.nameLocale, category: shoppingProducts.category, categorySource: shoppingProducts.categorySource })
		.from(shoppingProducts).where(inArray(shoppingProducts.userId, owners)).orderBy(shoppingProducts.name).limit(MAX_PRODUCTS).all();
	const altNames = namesByProduct(db, owners, products.map(product => product.id));
	const priority = (ownerId: string) => ownerId === user!.id ? 0 : 1;
	const entries = products.sort((a, b) => priority(a.userId) - priority(b.userId)).map(product => ({
		name: product.name,
		nameLocale: product.nameLocale,
		names: (altNames.get(product.id) ?? []).map(row => ({ locale: row.locale, name: row.name })),
		// The list shows the catalog category too (one the user chose wins over the rules).
		...(product.category ? { category: product.category, categorySource: product.categorySource } : {})
	}));
	return Response.json({ entries });
};
