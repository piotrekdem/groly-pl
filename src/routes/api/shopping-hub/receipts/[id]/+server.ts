import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts, shoppingProductBarcodes, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { parseShoppingCurrency, roundMoney, sumMoney } from '#lib/shoppingMoney';

type ReceiptLine = { name: string; brand?: string | null; barcode?: string | null; unit?: string | null; price: number; quantity?: number };

export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const receiptId = event.params.id;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	const storeName = typeof body.storeName === 'string' ? body.storeName.trim().slice(0, 100) || null : null;
	const purchasedAt = Number(body.purchasedAt);
	const lines = body.items as ReceiptLine[];
	const requestedCurrency = body.currency == null ? null : parseShoppingCurrency(body.currency);
	if (body.currency != null && !requestedCurrency) return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	if (!receiptId || !Number.isFinite(purchasedAt) || purchasedAt <= 0 || !Array.isArray(lines) || lines.length < 1 || lines.length > 100) {
		return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	}
	for (const line of lines) {
		if (!line || typeof line.name !== 'string' || !line.name.trim() || line.name.length > 160 ||
			!Number.isFinite(line.price) || line.price < 0 || line.price > 100000 ||
			(line.quantity !== undefined && (!Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 10000)) ||
			(line.brand !== undefined && line.brand !== null && (typeof line.brand !== 'string' || line.brand.length > 120)) ||
			(line.unit !== undefined && line.unit !== null && (typeof line.unit !== 'string' || line.unit.length > 80)) ||
			(line.barcode !== undefined && line.barcode !== null && (typeof line.barcode !== 'string' || (line.barcode.trim() !== '' && !/^\d{8,14}$/.test(line.barcode.trim()))))) {
			return Response.json({ error: 'Invalid receipt line' }, { status: 400 });
		}
	}
	const existing = db.select().from(shoppingReceipts)
		.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).get();
	if (!existing) return Response.json({ error: 'Receipt not found' }, { status: 404 });
	const currency = requestedCurrency ?? parseShoppingCurrency(existing.currency) ?? 'EUR';
	const total = sumMoney(lines.map(line => roundMoney(line.price)));
	const updatedAt = Date.now();
	db.transaction(tx => {
		tx.update(shoppingReceipts).set({ storeName, purchasedAt, total, currency })
			.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).run();
		tx.delete(shoppingReceiptItemSnapshots).where(and(eq(shoppingReceiptItemSnapshots.receiptId, receiptId), eq(shoppingReceiptItemSnapshots.userId, user!.id))).run();
		tx.delete(shoppingPriceObservations)
			.where(and(eq(shoppingPriceObservations.receiptId, receiptId), eq(shoppingPriceObservations.userId, user!.id))).run();
		// Reuse products created earlier in this same receipt edit.
		const catalog = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).all();
		for (const line of lines) {
			const name = line.name.trim();
			const barcode = typeof line.barcode === 'string' && line.barcode.trim() ? line.barcode.trim() : null;
			const barcodeMatch = barcode
				? tx.select({ product: shoppingProducts }).from(shoppingProductBarcodes).innerJoin(shoppingProducts, eq(shoppingProductBarcodes.productId, shoppingProducts.id)).where(and(eq(shoppingProductBarcodes.userId, user!.id), eq(shoppingProductBarcodes.barcode, barcode))).get()?.product
					?? tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, user!.id), eq(shoppingProducts.barcode, barcode))).get()
				: undefined;
			let product = barcodeMatch ?? findMatchingShoppingProduct(catalog, { name, brand: line.brand, barcode, unit: line.unit });
			if (!product) {
				const productId = generateId(16);
				tx.insert(shoppingProducts).values({
					id: productId, userId: user!.id, name,
					brand: line.brand?.trim() || null, barcode,
					unit: line.unit?.trim() || null, createdAt: updatedAt, updatedAt
				}).run();
				product = tx.select().from(shoppingProducts).where(eq(shoppingProducts.id, productId)).get()!;
				if (product) catalog.push(product);
			}
			if (!product) throw new Error('Failed to resolve shopping product');
			if (barcode) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: product.id, barcode, createdAt: updatedAt }).onConflictDoNothing().run();
			tx.insert(shoppingPriceObservations).values({
				id: generateId(16), userId: user!.id, productId: product.id, receiptId,
				storeName, price: roundMoney(line.price), quantity: line.quantity ?? 1,
				unit: line.unit?.trim() || product.unit, currency, purchasedAt, createdAt: updatedAt
			}).run();
		}
	});
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency });
};
