import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations } from '#lib/db/schema';
import { desc, eq } from 'drizzle-orm';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const query = (event.url.searchParams.get('q') ?? '').trim().toLocaleLowerCase();
	if (query.length < 1 || query.length > 100) return Response.json({ products: [] });

	const products = db.select().from(shoppingProducts)
		.where(eq(shoppingProducts.userId, user!.id))
		.orderBy(shoppingProducts.name).all()
		.filter(product => product.name.toLocaleLowerCase().includes(query) ||
			(product.brand ?? '').toLocaleLowerCase().includes(query));

	const prices = db.select().from(shoppingPriceObservations)
		.where(eq(shoppingPriceObservations.userId, user!.id))
		.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all();
	const latestByProduct = new Map<string, typeof prices[number]>();
	for (const price of prices) {
		if (!latestByProduct.has(price.productId)) latestByProduct.set(price.productId, price);
	}
	const rank = (product: typeof products[number]) => {
		const name = product.name.toLocaleLowerCase();
		return name === query ? 0 : name.startsWith(query) ? 1 : (product.brand ?? '').toLocaleLowerCase().startsWith(query) ? 2 : 3;
	};
	const results = products.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 8);
	return Response.json({ products: results.map(product => ({ ...product, latestPrice: latestByProduct.get(product.id) ?? null })) });
};
