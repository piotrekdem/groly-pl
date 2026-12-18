import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts, shoppingProductBarcodes } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { parseShoppingCurrency, roundMoney, sumMoney, type ShoppingCurrency } from '#lib/shoppingMoney';

type ReceiptLine = { name: string; brand?: string | null; barcode?: string | null; unit?: string | null; price: number; quantity?: number };

function validateReceipt(body: any): { storeName: string | null; purchasedAt: number; currency: ShoppingCurrency; lines: ReceiptLine[] } | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	const storeName = typeof body.storeName === 'string' ? body.storeName.trim().slice(0, 100) || null : null;
	const purchasedAt = Number(body.purchasedAt);
	const lines = body.items as ReceiptLine[];
	const currency = body.currency == null ? 'EUR' : parseShoppingCurrency(body.currency);
	if (!currency) return null;
	if (!Number.isFinite(purchasedAt) || purchasedAt <= 0 || !Array.isArray(lines) || lines.length < 1 || lines.length > 100) return null;
	for (const line of lines) {
		if (!line || typeof line.name !== 'string' || !line.name.trim() || line.name.length > 160 ||
			!Number.isFinite(line.price) || line.price < 0 || line.price > 100000 ||
			(line.quantity !== undefined && (!Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 10000)) ||
			(line.brand !== undefined && line.brand !== null && (typeof line.brand !== 'string' || line.brand.length > 120)) ||
			(line.unit !== undefined && line.unit !== null && (typeof line.unit !== 'string' || line.unit.length > 80)) ||
			(line.barcode !== undefined && line.barcode !== null && (typeof line.barcode !== 'string' || (line.barcode.trim() !== '' && !/^\d{8,14}$/.test(line.barcode.trim()))))) return null;
	}
	return { storeName, purchasedAt, currency, lines };
}

function upsertReceiptLines(tx: any, userId: string, receiptId: string, storeName: string | null, purchasedAt: number, currency: ShoppingCurrency, lines: ReceiptLine[], createdAt: number) {
	// Keep the in-memory catalog current while processing this receipt so repeated
	// lines for the same newly-created product do not create duplicate products.
	const catalog = tx.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	for (const line of lines) {
		const name = line.name.trim();
		const barcode = typeof line.barcode === 'string' && line.barcode.trim() ? line.barcode.trim() : null;
		const barcodeMatch = barcode
			? tx.select({ product: shoppingProducts }).from(shoppingProductBarcodes).innerJoin(shoppingProducts, eq(shoppingProductBarcodes.productId, shoppingProducts.id)).where(and(eq(shoppingProductBarcodes.userId, userId), eq(shoppingProductBarcodes.barcode, barcode))).get()?.product
				?? tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, userId), eq(shoppingProducts.barcode, barcode))).get()
			: undefined;
		let product = barcodeMatch ?? findMatchingShoppingProduct(catalog, { name, brand: line.brand, barcode, unit: line.unit });
		if (!product) {
			const productId = generateId(16);
			tx.insert(shoppingProducts).values({
				id: productId, userId, name,
				brand: line.brand?.trim() || null, barcode,
				unit: line.unit?.trim() || null, createdAt, updatedAt: createdAt
			}).run();
			product = tx.select().from(shoppingProducts).where(eq(shoppingProducts.id, productId)).get()!;
			if (product) catalog.push(product);
		}
		if (!product) throw new Error('Failed to resolve shopping product');
		if (barcode) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId, productId: product.id, barcode, createdAt }).onConflictDoNothing().run();
		tx.insert(shoppingPriceObservations).values({
			id: generateId(16), userId, productId: product.id, receiptId,
			storeName, price: roundMoney(line.price), quantity: line.quantity ?? 1,
			unit: line.unit?.trim() || product.unit, currency, purchasedAt, createdAt
		}).run();
	}
}

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const parsed = validateReceipt(await event.request.json().catch(() => null));
	if (!parsed) return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	const { storeName, purchasedAt, currency, lines } = parsed;
	const receiptId = generateId(16);
	const createdAt = Date.now();
	// Each line price is the amount paid for that line; the total is rounded to cents.
	const total = sumMoney(lines.map(line => roundMoney(line.price)));
	db.transaction(tx => {
		tx.insert(shoppingReceipts).values({
			id: receiptId, userId: user!.id, storeName, purchasedAt, total,
			currency, source: 'manual', status: 'confirmed', createdAt
		}).run();
		upsertReceiptLines(tx, user!.id, receiptId, storeName, purchasedAt, currency, lines, createdAt);
	});
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency }, { status: 201 });
};
