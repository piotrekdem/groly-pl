import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts, shoppingProductBarcodes, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { and, desc, eq } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { parseShoppingCurrency, roundMoney } from '#lib/shoppingMoney';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const products = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).orderBy(shoppingProducts.name).all();
	const prices = db.select().from(shoppingPriceObservations).where(eq(shoppingPriceObservations.userId, user!.id)).orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all();
	const barcodes = db.select().from(shoppingProductBarcodes).where(eq(shoppingProductBarcodes.userId, user!.id)).all();
	const snapshots = db.select().from(shoppingReceiptItemSnapshots).where(eq(shoppingReceiptItemSnapshots.userId, user!.id)).all();
	const receipts = db.select().from(shoppingReceipts).where(eq(shoppingReceipts.userId, user!.id)).orderBy(desc(shoppingReceipts.purchasedAt), desc(shoppingReceipts.createdAt), desc(shoppingReceipts.id)).all();
	const productById = new Map(products.map(product => [product.id, product]));
	const pricesByProduct = new Map<string, typeof prices>();
	const pricesByReceipt = new Map<string, typeof prices>();
	for (const price of prices) {
		const productPrices = pricesByProduct.get(price.productId) ?? [];
		productPrices.push(price);
		pricesByProduct.set(price.productId, productPrices);
		if (price.receiptId) {
			const receiptPrices = pricesByReceipt.get(price.receiptId) ?? [];
			receiptPrices.push(price);
			pricesByReceipt.set(price.receiptId, receiptPrices);
		}
	}
	return Response.json({
		products: products.map(product => {
			const history = pricesByProduct.get(product.id) ?? [];
			return { ...product, barcodes: [...new Set([...barcodes.filter(code => code.productId === product.id).map(code => code.barcode), ...(product.barcode ? [product.barcode] : [])])], latestPrice: history[0] ?? null, priceHistory: history };
		}),
		receipts: receipts.map(receipt => ({
			...receipt,
			itemCount: (pricesByReceipt.get(receipt.id) ?? []).length + snapshots.filter(item => item.receiptId === receipt.id).length,
			items: [...(pricesByReceipt.get(receipt.id) ?? []).map(price => ({
				...price,
				productName: productById.get(price.productId)?.name ?? 'Unknown product'
			})), ...snapshots.filter(item => item.receiptId === receipt.id).map(item => ({ ...item, productName: item.productName, productId: null }))]
		})),
		stats: {
			productCount: products.length,
			priceCount: prices.length,
			receiptCount: receipts.length
		}
	});
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return Response.json({ error: 'Invalid product details' }, { status: 400 });
	}
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const brand = typeof body.brand === 'string' ? body.brand.trim() || null : null;
	const barcode = typeof body.barcode === 'string' ? body.barcode.trim() || null : null;
	const unit = typeof body.unit === 'string' ? body.unit.trim() || null : null;
	if (!name || name.length > 160 ||
		(body.brand != null && (typeof body.brand !== 'string' || body.brand.trim().length > 120)) ||
		(body.unit != null && (typeof body.unit !== 'string' || body.unit.trim().length > 80)) ||
		(body.barcode != null && typeof body.barcode !== 'string') ||
		(barcode && !/^\d{8,14}$/.test(barcode))) {
		return Response.json({ error: 'Invalid product details' }, { status: 400 });
	}
	const existingProducts = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).all();
	const barcodeMatch = barcode
		? db.select({ product: shoppingProducts }).from(shoppingProductBarcodes).innerJoin(shoppingProducts, eq(shoppingProductBarcodes.productId, shoppingProducts.id)).where(and(eq(shoppingProductBarcodes.userId, user!.id), eq(shoppingProductBarcodes.barcode, barcode))).get()?.product
			?? db.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, user!.id), eq(shoppingProducts.barcode, barcode))).get()
		: undefined;
	const match = barcodeMatch ?? findMatchingShoppingProduct(existingProducts, { name, brand, barcode, unit });
	if (match) {
		if (barcode) db.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: match.id, barcode, createdAt: Date.now() }).onConflictDoNothing().run();
		return Response.json({ ...match, matched: true }, { status: 200 });
	}
	const ts = Date.now();
	const id = generateId(16);
	const created = db.insert(shoppingProducts).values({
		id, userId: user!.id, name, brand, barcode, unit, createdAt: ts, updatedAt: ts
	}).onConflictDoNothing().run();
	if (!created.changes) return Response.json({ error: 'Product could not be created' }, { status: 409 });
	if (barcode) db.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: id, barcode, createdAt: ts }).onConflictDoNothing().run();
	return Response.json({ id, name, brand, barcode, barcodes: barcode ? [barcode] : [], unit, createdAt: ts, updatedAt: ts }, { status: 201 });
};



export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return Response.json({ error: 'Invalid product details' }, { status: 400 });
	}
	const id = typeof body.id === 'string' ? body.id.trim() : '';
	const name = typeof body?.name === 'string' ? body.name.trim() : '';
	const brand = typeof body?.brand === 'string' ? body.brand.trim() || null : null;
	const unit = typeof body?.unit === 'string' ? body.unit.trim() || null : null;
	const rawPrice = body?.price;
	const hasPrice = rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '';
	const price = hasPrice ? Number(String(rawPrice).replace(',', '.')) : null;
	const storeName = typeof body?.storeName === 'string' ? body.storeName.trim().slice(0, 100) || null : null;
	const purchasedAt = body?.purchasedAt == null || body.purchasedAt === '' ? Date.now() : Number(body.purchasedAt);
	const currency = body.currency == null || body.currency === '' ? 'EUR' : parseShoppingCurrency(body.currency);
	if (!id || !name || name.length > 160 ||
		(body.brand != null && (typeof body.brand !== 'string' || body.brand.trim().length > 120)) ||
		(body.unit != null && (typeof body.unit !== 'string' || body.unit.trim().length > 80)) ||
		(hasPrice && (!Number.isFinite(price) || roundMoney(price!) <= 0 || price! > 1000000)) ||
		!currency || !Number.isFinite(purchasedAt) || purchasedAt <= 0) {
		return Response.json({ error: 'Invalid product details' }, { status: 400 });
	}
	const ts = Date.now();
	const updated = db.transaction(tx => {
		const product = tx.select().from(shoppingProducts)
			.where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).get();
		if (!product) return false;
		tx.update(shoppingProducts).set({ name, brand, unit, updatedAt: ts })
			.where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).run();
		if (hasPrice) tx.insert(shoppingPriceObservations).values({
			id: generateId(16), userId: user!.id, productId: id, receiptId: null,
			storeName, price: roundMoney(price!), quantity: 1, unit, currency: currency!, purchasedAt, createdAt: ts
		}).run();
		return true;
	});
	if (!updated) return Response.json({ error: 'Product not found' }, { status: 404 });
	return Response.json({ ok: true, id, name, brand, unit, priceAdded: hasPrice });
};

export const DELETE: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const id = typeof body?.id === 'string' ? body.id.trim() : '';
	if (!id) return Response.json({ error: 'Product ID is required' }, { status: 400 });
	const deleted = db.transaction(tx => {
		const product = tx.select().from(shoppingProducts)
			.where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).get();
		if (!product) return false;
		const observations = tx.select().from(shoppingPriceObservations).where(and(eq(shoppingPriceObservations.productId, id), eq(shoppingPriceObservations.userId, user!.id))).all();
		for (const item of observations) if (item.receiptId) tx.insert(shoppingReceiptItemSnapshots).values({
			id: generateId(16), userId: user!.id, receiptId: item.receiptId, productName: product.name,
			storeName: item.storeName, price: item.price, quantity: item.quantity, unit: item.unit,
			currency: item.currency, purchasedAt: item.purchasedAt, createdAt: item.createdAt
		}).run();
		tx.delete(shoppingProducts).where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).run();
		return true;
	});
	if (!deleted) return Response.json({ error: 'Product not found' }, { status: 404 });
	return Response.json({ ok: true, id });
};
