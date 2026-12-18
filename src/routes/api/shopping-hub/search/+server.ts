import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations } from '#lib/db/schema';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';
import { shoppingError } from '#lib/shoppingErrors';
import { toSharedPrice } from '#lib/shoppingSharing';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	const rawQuery = (event.url.searchParams.get('q') ?? '').trim();
	const listId = (event.url.searchParams.get('listId') ?? '').trim();
	// names=1 returns only the names of products the user may see (own and shared
	// with consent). The add-item bar uses them locally to keep catalog phrases
	// such as "Sól i pieprz" together while splitting the rest.
	const namesOnly = event.url.searchParams.get('names') === '1';
	if (!namesOnly && (rawQuery.length < 1 || rawQuery.length > 100)) return Response.json({ products: [] });
	const query = normalizeShoppingProductName(rawQuery);
	if (!namesOnly && !query) return Response.json({ products: [] });

	const loaded = loadSharingAccess(user!.id, listId);
	if (!loaded.ok) return shoppingError(loaded.code, loaded.status);
	const { access } = loaded;
	const catalogOwnerIds = [user!.id, ...access.owners('catalog')];

	if (namesOnly) {
		const names = db.select({ name: shoppingProducts.name }).from(shoppingProducts)
			.where(inArray(shoppingProducts.userId, catalogOwnerIds)).limit(5000).all();
		return Response.json({ names: [...new Set(names.map(row => row.name))] });
	}

	const keyOf = (value: string | null) => normalizeShoppingProductName(value ?? '');
	const products = db.select({
		id: shoppingProducts.id, userId: shoppingProducts.userId, name: shoppingProducts.name,
		brand: shoppingProducts.brand, unit: shoppingProducts.unit
	}).from(shoppingProducts)
		.where(inArray(shoppingProducts.userId, catalogOwnerIds))
		.orderBy(shoppingProducts.name).all()
		.filter(product => keyOf(product.name).includes(query) || keyOf(product.brand).includes(query));

	const rank = (product: typeof products[number]) => {
		const name = keyOf(product.name);
		return name === query ? 0 : name.startsWith(query) ? 1 : keyOf(product.brand).startsWith(query) ? 2 : 3;
	};
	const results = products.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 12);

	// Prices: own always, others only with "prices" consent for this requester.
	const priceAllowed = (ownerId: string) => ownerId === user!.id || access.allows(ownerId, 'prices');
	const priced = results.filter(product => priceAllowed(product.userId));
	const prices = priced.length
		? db.select().from(shoppingPriceObservations)
			.where(and(
				inArray(shoppingPriceObservations.userId, [...new Set(priced.map(product => product.userId))]),
				inArray(shoppingPriceObservations.productId, priced.map(product => product.id))
			))
			.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all()
		: [];
	const latestByProduct = new Map<string, typeof prices[number]>();
	for (const price of prices) if (!latestByProduct.has(price.productId)) latestByProduct.set(price.productId, price);

	let sharedIndex = 0;
	return Response.json({ products: results.map(product => {
		const isOwn = product.userId === user!.id;
		const sourceUsername = isOwn ? null : access.usernameById.get(product.userId) ?? null;
		const latest = priceAllowed(product.userId) ? latestByProduct.get(product.id) : undefined;
		return {
			// Other users' internal ids never leave the server.
			id: isOwn ? product.id : `shared:${sharedIndex++}`,
			name: product.name,
			brand: product.brand,
			unit: product.unit,
			sourceUsername,
			isOwn,
			latestPrice: latest ? toSharedPrice(latest, product.name, sourceUsername) : null
		};
	}) });
};
