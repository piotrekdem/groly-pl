import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts } from '#lib/db/schema';
import { and, eq, sql } from 'drizzle-orm';

type ReceiptLine = { name: string; brand?: string | null; barcode?: string | null; unit?: string | null; price: number; quantity?: number };

function validateReceipt(body: any): { storeName: string | null; purchasedAt: number; lines: ReceiptLine[] } | null {
	const storeName = typeof body.storeName === 'string' ? body.storeName.trim().slice(0, 100) || null : null;
	const purchasedAt = Number(body.purchasedAt);
	const lines = body.items as ReceiptLine[];
	if (!Number.isFinite(purchasedAt) || purchasedAt <= 0 || !Array.isArray(lines) || lines.length < 1 || lines.length > 100) return null;
	for (const line of lines) {
		if (!line || typeof line.name !== 'string' || !line.name.trim() || line.name.length > 160 ||
			!Number.isFinite(line.price) || line.price < 0 || line.price > 100000 ||
			(line.quantity !== undefined && (!Number.isFinite(line.quantity) || line.quantity <= 0 || line.quantity > 10000)) ||
			(line.barcode && !/^\\d{8,14}$/.test(line.barcode))) return null;
	}
	return { storeName, purchasedAt, lines };
}

function upsertReceiptLines(tx: any, userId: string, receiptId: string, storeName: string | null, purchasedAt: number, lines: ReceiptLine[], createdAt: number) {
	for (const line of lines) {
		const name = line.name.trim();
		const barcode = typeof line.barcode === 'string' && line.barcode.trim() ? line.barcode.trim() : null;
		let product = barcode
			? tx.select().from(shoppingProducts).where(and(eq(shoppingProducts.userId, userId), eq(shoppingProducts.barcode, barcode))).get()
			: undefined;
		if (!product) product = tx.select().from(shoppingProducts)
			.where(and(eq(shoppingProducts.userId, userId), sql`lower(${shoppingProducts.name}) = lower(${name})`)).get();
		if (!product) {
			const productId = generateId(16);
			tx.insert(shoppingProducts).values({
				id: productId, userId, name,
				brand: line.brand?.trim() || null, barcode,
				unit: line.unit?.trim() || null, createdAt, updatedAt: createdAt
			}).run();
			product = tx.select().from(shoppingProducts).where(eq(shoppingProducts.id, productId)).get()!;
		}
		tx.insert(shoppingPriceObservations).values({
			id: generateId(16), userId, productId: product.id, receiptId,
			storeName, price: line.price, quantity: line.quantity ?? 1,
			unit: line.unit?.trim() || product.unit, currency: 'EUR', purchasedAt, createdAt
		}).run();
	}
}

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const parsed = validateReceipt(await event.request.json());
	if (!parsed) return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	const { storeName, purchasedAt, lines } = parsed;
	const receiptId = generateId(16);
	const createdAt = Date.now();
	const total = lines.reduce((sum, line) => sum + line.price, 0);
	db.transaction(tx => {
		tx.insert(shoppingReceipts).values({
			id: receiptId, userId: user!.id, storeName, purchasedAt, total,
			currency: 'EUR', source: 'manual', status: 'confirmed', createdAt
		}).run();
		upsertReceiptLines(tx, user!.id, receiptId, storeName, purchasedAt, lines, createdAt);
	});
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total }, { status: 201 });
};

export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const receiptId = event.params.id;
	if (!receiptId) return Response.json({ error: 'Receipt ID required' }, { status: 400 });
	const parsed = validateReceipt(await event.request.json());
	if (!parsed) return Response.json({ error: 'Invalid receipt data' }, { status: 400 });
	const { storeName, purchasedAt, lines } = parsed;
	const existing = db.select().from(shoppingReceipts)
		.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).get();
	if (!existing) return Response.json({ error: 'Receipt not found' }, { status: 404 });
	const total = lines.reduce((sum, line) => sum + line.price, 0);
	const updatedAt = Date.now();
	db.transaction(tx => {
		tx.update(shoppingReceipts).set({ storeName, purchasedAt, total })
			.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).run();
		tx.delete(shoppingPriceObservations)
			.where(and(eq(shoppingPriceObservations.receiptId, receiptId), eq(shoppingPriceObservations.userId, user!.id))).run();
		upsertReceiptLines(tx, user!.id, receiptId, storeName, purchasedAt, lines, updatedAt);
	});
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total });
};
