import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { lists, listMembers, users, shoppingProducts, shoppingPriceObservations } from '#lib/db/schema';
import { shoppingError } from '#lib/shoppingErrors';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';

type Sharing = {
	catalog?: { participants?: boolean; global?: boolean };
	prices?: { participants?: boolean; global?: boolean };
};

function readSharing(value: string | null): Sharing {
	if (!value) return {};
	try {
		const settings = JSON.parse(value);
		return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings.shoppingSharing ?? {} : {};
	} catch {
		return {};
	}
}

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

	let participantIds = new Set<string>([user!.id]);
	if (listId) {
		const list = db.select({ id: lists.id, ownerId: lists.ownerId, kind: lists.kind })
			.from(lists).where(eq(lists.id, listId)).get();
		if (!list || list.kind !== 'shopping') return shoppingError('list_not_found', 404);
		const membership = db.select({ userId: listMembers.userId })
			.from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, user!.id), eq(listMembers.status, 'accepted')))
			.get();
		if (list.ownerId !== user!.id && !membership) return shoppingError('forbidden', 403);
		participantIds.add(list.ownerId);
		const acceptedMembers = db.select({ userId: listMembers.userId })
			.from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.status, 'accepted')))
			.all();
		for (const member of acceptedMembers) participantIds.add(member.userId);
	}

	// "Global" means every account in this Groly installation, never the public internet.
	const allUsers = db.select({ id: users.id, username: users.username, settings: users.settings }).from(users).all();
	const usernameById = new Map(allUsers.map(row => [row.id, row.username]));
	const sharingById = new Map(allUsers.map(row => [row.id, readSharing(row.settings)]));
	const allowedCatalogIds = new Set<string>([user!.id]);
	for (const row of allUsers) {
		const sharing = sharingById.get(row.id);
		if (participantIds.has(row.id) && sharing?.catalog?.participants === true) allowedCatalogIds.add(row.id);
		if (sharing?.catalog?.global === true) allowedCatalogIds.add(row.id);
	}
	if (namesOnly) {
		const names = db.select({ name: shoppingProducts.name }).from(shoppingProducts)
			.where(inArray(shoppingProducts.userId, [...allowedCatalogIds])).limit(5000).all();
		return Response.json({ names: [...new Set(names.map(row => row.name))] });
	}
	const keyOf = (value: string | null) => normalizeShoppingProductName(value ?? '');
	const products = db.select({
		id: shoppingProducts.id,
		userId: shoppingProducts.userId,
		name: shoppingProducts.name,
		brand: shoppingProducts.brand,
		unit: shoppingProducts.unit
	}).from(shoppingProducts)
		.where(inArray(shoppingProducts.userId, [...allowedCatalogIds]))
		.orderBy(shoppingProducts.name).all()
		.filter(product => keyOf(product.name).includes(query) || keyOf(product.brand).includes(query));

	const priceAllowed = (ownerId: string) => {
		if (ownerId === user!.id) return true;
		const sharing = sharingById.get(ownerId);
		return (participantIds.has(ownerId) && sharing?.prices?.participants === true) || sharing?.prices?.global === true;
	};
	const priceProducts = products.filter(product => priceAllowed(product.userId));
	const priceProductIds = priceProducts.map(product => product.id);
	const priceOwnerIds = [...new Set(priceProducts.map(product => product.userId))];
	const prices = priceProductIds.length
		? db.select().from(shoppingPriceObservations)
			.where(and(inArray(shoppingPriceObservations.userId, priceOwnerIds), inArray(shoppingPriceObservations.productId, priceProductIds)))
			.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all()
		: [];
	const latestByProduct = new Map<string, typeof prices[number]>();
	for (const price of prices) if (!latestByProduct.has(price.productId)) latestByProduct.set(price.productId, price);

	const rank = (product: typeof products[number]) => {
		const name = keyOf(product.name);
		return name === query ? 0 : name.startsWith(query) ? 1 : keyOf(product.brand).startsWith(query) ? 2 : 3;
	};
	const results = products.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 12);
	return Response.json({ products: results.map(product => ({
		id: product.id,
		name: product.name,
		brand: product.brand,
		unit: product.unit,
		sourceUsername: usernameById.get(product.userId) ?? null,
		isOwn: product.userId === user!.id,
		latestPrice: priceAllowed(product.userId) ? latestByProduct.get(product.id) ?? null : null
	})) });
};
