import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import {
	lists, listMembers, users, shoppingProducts, shoppingPriceObservations,
	shoppingReceipts, shoppingProductBarcodes, shoppingReceiptItemSnapshots
} from '#lib/db/schema';
import { and, desc, eq, inArray } from 'drizzle-orm';

type Consent = { participants?: boolean; global?: boolean };
type Sharing = { catalog?: Consent; prices?: Consent; receipts?: Consent; history?: Consent };

function readSharing(value: string | null): Sharing {
	if (!value) return {};
	try {
		const settings = JSON.parse(value);
		const sharing = settings && typeof settings === 'object' && !Array.isArray(settings)
			? settings.shoppingSharing : null;
		return sharing && typeof sharing === 'object' && !Array.isArray(sharing) ? sharing : {};
	} catch { return {}; }
}

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;

	const listId = (event.url.searchParams.get('listId') ?? '').trim();
	const participantIds = new Set<string>();
	if (listId) {
		const list = db.select({ id: lists.id, ownerId: lists.ownerId, kind: lists.kind })
			.from(lists).where(eq(lists.id, listId)).get();
		if (!list || list.kind !== 'shopping') return Response.json({ error: 'List not found' }, { status: 404 });
		const membership = db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, user!.id), eq(listMembers.status, 'accepted'))).get();
		if (list.ownerId !== user!.id && !membership) return Response.json({ error: 'Forbidden' }, { status: 403 });
		participantIds.add(list.ownerId);
		const members = db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.status, 'accepted'))).all();
		for (const member of members) participantIds.add(member.userId);
	}
	participantIds.delete(user!.id);

	const accounts = db.select({ id: users.id, username: users.username, settings: users.settings }).from(users).all();
	const accountById = new Map(accounts.map(account => [account.id, account]));
	const sharingById = new Map(accounts.map(account => [account.id, readSharing(account.settings)]));
	const allowed = (ownerId: string, category: keyof Sharing) => {
		const consent = sharingById.get(ownerId)?.[category];
		return (participantIds.has(ownerId) && consent?.participants === true) || consent?.global === true;
	};
	const catalogOwners = accounts.filter(account => allowed(account.id, 'catalog'));
	const ownerIds = catalogOwners.map(account => account.id);
	const priceOwnerIds = accounts.filter(account => allowed(account.id, 'prices')).map(account => account.id);
	const historyOwnerIds = accounts.filter(account => allowed(account.id, 'history')).map(account => account.id);
	const receiptOwnerIds = accounts.filter(account => allowed(account.id, 'receipts')).map(account => account.id);
	if (!ownerIds.length && !priceOwnerIds.length && !historyOwnerIds.length && !receiptOwnerIds.length) return Response.json({ products: [], prices: [], receipts: [], history: [] });

	const products = ownerIds.length ? db.select().from(shoppingProducts)
		.where(inArray(shoppingProducts.userId, ownerIds)).orderBy(shoppingProducts.name).all() : [];
	const barcodes = db.select().from(shoppingProductBarcodes)
		.where(inArray(shoppingProductBarcodes.userId, ownerIds)).all();
	const productsWithCodes = products.map(product => ({
		id: product.id, name: product.name, brand: product.brand, unit: product.unit,
		sourceUsername: accountById.get(product.userId)?.username ?? null,
		barcodes: [...new Set([
			...barcodes.filter(code => code.productId === product.id).map(code => code.barcode),
			...(product.barcode ? [product.barcode] : [])
		])]
	}));

	const allObservationOwners = [...new Set([...priceOwnerIds, ...historyOwnerIds, ...receiptOwnerIds])];
	const observations = allObservationOwners.length ? db.select().from(shoppingPriceObservations)
		.where(inArray(shoppingPriceObservations.userId, allObservationOwners))
		.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all() : [];
	const identityOwnerIds = [...new Set([...ownerIds, ...priceOwnerIds, ...historyOwnerIds, ...receiptOwnerIds])];
	const identityProducts = identityOwnerIds.length ? db.select().from(shoppingProducts)
		.where(inArray(shoppingProducts.userId, identityOwnerIds)).all() : [];
	const productById = new Map(identityProducts.map(product => [product.id, product]));
	const latestByProduct = new Map<string, typeof observations[number]>();
	for (const observation of observations) {
		if (priceOwnerIds.includes(observation.userId) && !latestByProduct.has(observation.productId)) latestByProduct.set(observation.productId, observation);
	}
	const prices = [...latestByProduct.values()].map(price => ({
		...price, productName: productById.get(price.productId)?.name ?? null,
		sourceUsername: accountById.get(price.userId)?.username ?? null
	}));
	const history = observations.filter(observation => historyOwnerIds.includes(observation.userId)).map(observation => ({
		...observation, productName: productById.get(observation.productId)?.name ?? null,
		sourceUsername: accountById.get(observation.userId)?.username ?? null
	}));

	const receipts = receiptOwnerIds.length ? db.select().from(shoppingReceipts)
		.where(inArray(shoppingReceipts.userId, receiptOwnerIds))
		.orderBy(desc(shoppingReceipts.purchasedAt), desc(shoppingReceipts.createdAt)).all() : [];
	const receiptIds = receipts.map(receipt => receipt.id);
	const receiptLines = receiptIds.length ? observations.filter(observation =>
		receiptOwnerIds.includes(observation.userId) && observation.receiptId && receiptIds.includes(observation.receiptId)) : [];
	const snapshots = receiptIds.length ? db.select().from(shoppingReceiptItemSnapshots)
		.where(inArray(shoppingReceiptItemSnapshots.userId, receiptOwnerIds)).all()
		.filter(snapshot => receiptIds.includes(snapshot.receiptId)) : [];
	const receiptsWithItems = receipts.map(receipt => ({
		...receipt,
		sourceUsername: accountById.get(receipt.userId)?.username ?? null,
		items: [
			...receiptLines.filter(line => line.receiptId === receipt.id).map(line => ({
				...line, productName: productById.get(line.productId)?.name ?? 'Unknown product'
			})),
			...snapshots.filter(snapshot => snapshot.receiptId === receipt.id).map(snapshot => ({
				...snapshot, productId: null, productName: snapshot.productName
			}))
		]
	}));

	return Response.json({ products: productsWithCodes, prices, receipts: receiptsWithItems, history });
};
