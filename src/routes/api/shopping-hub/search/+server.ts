import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { lists, listMembers, users, shoppingProducts, shoppingPriceObservations } from '#lib/db/schema';
import { and, desc, eq, inArray } from 'drizzle-orm';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	const query = (event.url.searchParams.get('q') ?? '').trim().toLocaleLowerCase();
	const listId = (event.url.searchParams.get('listId') ?? '').trim();
	if (query.length < 1 || query.length > 100 || !listId) return Response.json({ products: [] });

	// Only the owner and accepted members of this exact shopping list can search its participants' catalogues.
	const list = db.select({ id: lists.id, ownerId: lists.ownerId, kind: lists.kind })
		.from(lists).where(eq(lists.id, listId)).get();
	if (!list || list.kind !== 'shopping') return Response.json({ error: 'List not found' }, { status: 404 });

	const membership = db.select({ userId: listMembers.userId })
		.from(listMembers)
		.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, user!.id), eq(listMembers.status, 'accepted')))
		.get();
	if (list.ownerId !== user!.id && !membership) return Response.json({ error: 'Forbidden' }, { status: 403 });

	const participantIds = new Set<string>([list.ownerId, user!.id]);
	const acceptedMembers = db.select({ userId: listMembers.userId })
		.from(listMembers)
		.where(and(eq(listMembers.listId, listId), eq(listMembers.status, 'accepted')))
		.all();
	for (const member of acceptedMembers) participantIds.add(member.userId);
	const ids = [...participantIds];

	const products = db.select({
		id: shoppingProducts.id,
		userId: shoppingProducts.userId,
		name: shoppingProducts.name,
		brand: shoppingProducts.brand,
		unit: shoppingProducts.unit
	}).from(shoppingProducts)
		.where(inArray(shoppingProducts.userId, ids))
		.orderBy(shoppingProducts.name).all()
		.filter(product => product.name.toLocaleLowerCase().includes(query) ||
			(product.brand ?? '').toLocaleLowerCase().includes(query));

	const usernames = db.select({ id: users.id, username: users.username })
		.from(users).where(inArray(users.id, ids)).all();
	const usernameById = new Map(usernames.map(row => [row.id, row.username]));

	// Price observations remain private: only return the requesting user's own latest price.
	const ownProducts = products.filter(product => product.userId === user!.id);
	const ownProductIds = ownProducts.map(product => product.id);
	const prices = ownProductIds.length
		? db.select().from(shoppingPriceObservations)
			.where(and(eq(shoppingPriceObservations.userId, user!.id), inArray(shoppingPriceObservations.productId, ownProductIds)))
			.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all()
		: [];
	const latestByProduct = new Map<string, typeof prices[number]>();
	for (const price of prices) if (!latestByProduct.has(price.productId)) latestByProduct.set(price.productId, price);

	const rank = (product: typeof products[number]) => {
		const name = product.name.toLocaleLowerCase();
		return name === query ? 0 : name.startsWith(query) ? 1 : (product.brand ?? '').toLocaleLowerCase().startsWith(query) ? 2 : 3;
	};
	const results = products.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 12);
	return Response.json({ products: results.map(product => ({
		id: product.id,
		name: product.name,
		brand: product.brand,
		unit: product.unit,
		sourceUsername: usernameById.get(product.userId) ?? null,
		isOwn: product.userId === user!.id,
		latestPrice: product.userId === user!.id ? latestByProduct.get(product.id) ?? null : null
	})) });
};
