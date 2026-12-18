import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts, shoppingProductBarcodes, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { desc, inArray } from 'drizzle-orm';
import { shoppingError } from '#lib/shoppingErrors';
import { toSharedPrice } from '#lib/shoppingSharing';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';
import { namesByProduct } from '#lib/server/shoppingProductNames';

// Shopping data other users chose to share with the requester. Only an explicit
// whitelist of fields is returned: no user, receipt or product ids of other users.
export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const loaded = loadSharingAccess(user!.id, (event.url.searchParams.get('listId') ?? '').trim());
	if (!loaded.ok) return shoppingError(loaded.code, loaded.status);
	const { access } = loaded;
	const catalogOwnerIds = access.owners('catalog');
	const priceOwnerIds = access.owners('prices');
	const historyOwnerIds = access.owners('history');
	const receiptOwnerIds = access.owners('receipts');
	const empty = { products: [], prices: [], receipts: [], history: [] };
	if (!catalogOwnerIds.length && !priceOwnerIds.length && !historyOwnerIds.length && !receiptOwnerIds.length) return Response.json(empty);
	const username = (ownerId: string) => access.usernameById.get(ownerId) ?? null;

	const products = catalogOwnerIds.length
		? db.select().from(shoppingProducts).where(inArray(shoppingProducts.userId, catalogOwnerIds)).orderBy(shoppingProducts.name).all() : [];
	const barcodes = catalogOwnerIds.length
		? db.select().from(shoppingProductBarcodes).where(inArray(shoppingProductBarcodes.userId, catalogOwnerIds)).all() : [];
	const altNames = namesByProduct(db, catalogOwnerIds, products.map(product => product.id));
	const sharedProducts = products.map(product => ({
		name: product.name, nameLocale: product.nameLocale, brand: product.brand, unit: product.unit,
		names: (altNames.get(product.id) ?? []).map(row => ({ locale: row.locale, name: row.name })),
		sourceUsername: username(product.userId),
		barcodes: [...new Set([
			...barcodes.filter(code => code.productId === product.id).map(code => code.barcode),
			...(product.barcode ? [product.barcode] : [])
		])]
	}));

	const observationOwnerIds = [...new Set([...priceOwnerIds, ...historyOwnerIds, ...receiptOwnerIds])];
	const observations = observationOwnerIds.length ? db.select().from(shoppingPriceObservations)
		.where(inArray(shoppingPriceObservations.userId, observationOwnerIds))
		.orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all() : [];
	const productNameById = new Map((observationOwnerIds.length
		? db.select({ id: shoppingProducts.id, name: shoppingProducts.name }).from(shoppingProducts).where(inArray(shoppingProducts.userId, observationOwnerIds)).all()
		: []).map(product => [product.id, product.name]));
	// A product name accompanies a price only with "catalog" or "prices" consent.
	const nameFor = (ownerId: string, name: string | null | undefined) => access.allowsProductName(ownerId) ? name ?? null : null;
	const dto = (row: typeof observations[number]) => toSharedPrice(row, nameFor(row.userId, productNameById.get(row.productId)), username(row.userId));

	const latestByProduct = new Map<string, typeof observations[number]>();
	for (const row of observations) if (access.allows(row.userId, 'prices') && !latestByProduct.has(row.productId)) latestByProduct.set(row.productId, row);
	const prices = [...latestByProduct.values()].map(dto);
	const history = observations.filter(row => access.allows(row.userId, 'history')).map(dto);

	const receipts = receiptOwnerIds.length ? db.select().from(shoppingReceipts)
		.where(inArray(shoppingReceipts.userId, receiptOwnerIds))
		.orderBy(desc(shoppingReceipts.purchasedAt), desc(shoppingReceipts.createdAt)).all() : [];
	const receiptIds = new Set(receipts.map(receipt => receipt.id));
	const snapshots = receipts.length ? db.select().from(shoppingReceiptItemSnapshots)
		.where(inArray(shoppingReceiptItemSnapshots.userId, receiptOwnerIds)).all()
		.filter(snapshot => receiptIds.has(snapshot.receiptId)) : [];
	const sharedReceipts = receipts.map(receipt => {
		const items = [
			...observations.filter(row => row.receiptId === receipt.id && row.userId === receipt.userId).map(dto),
			...snapshots.filter(snapshot => snapshot.receiptId === receipt.id)
				.map(snapshot => toSharedPrice(snapshot, nameFor(receipt.userId, snapshot.productName), username(receipt.userId)))
		];
		return {
			storeName: receipt.storeName, purchasedAt: receipt.purchasedAt, total: receipt.total, currency: receipt.currency,
			sourceUsername: username(receipt.userId), itemCount: items.length, items
		};
	});

	return Response.json({ products: sharedProducts, prices, receipts: sharedReceipts, history });
};
