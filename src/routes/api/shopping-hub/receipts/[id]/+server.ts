import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingPriceObservations, shoppingReceipts, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { parseShoppingCurrency, sumMoney } from '#lib/shoppingMoney';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';
import { ShoppingApiError, shoppingError } from '#lib/shoppingErrors';
import { upsertReceiptLines, validateReceiptBody } from '#lib/server/shoppingReceipts';

function ownReceipt(receiptId: string, userId: string) {
	return db.select().from(shoppingReceipts)
		.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, userId))).get();
}

export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const receiptId = event.params.id;
	const parsed = validateReceiptBody(await event.request.json().catch(() => null));
	if (!parsed.ok) return shoppingError(parsed.code, 400, parsed.details);
	const existing = receiptId ? ownReceipt(receiptId, user!.id) : undefined;
	if (!existing) return shoppingError('receipt_not_found', 404);
	const { storeName, purchasedAt, lines } = parsed.value;
	const currency = parsed.value.currency ?? parseShoppingCurrency(existing.currency) ?? 'EUR';
	const total = sumMoney(lines.map(line => line.price));
	const updatedAt = Date.now();
	try {
		db.transaction(tx => {
			const snapshots = tx.select().from(shoppingReceiptItemSnapshots)
				.where(and(eq(shoppingReceiptItemSnapshots.receiptId, receiptId), eq(shoppingReceiptItemSnapshots.userId, user!.id))).all();
			const deletedProductNames = new Set(snapshots.map(snapshot => normalizeShoppingProductName(snapshot.productName)));
			tx.update(shoppingReceipts).set({ storeName, purchasedAt, total, currency, ...(parsed.value.receiptNumber !== undefined ? { receiptNumber: parsed.value.receiptNumber } : {}) })
				.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).run();
			tx.delete(shoppingReceiptItemSnapshots)
				.where(and(eq(shoppingReceiptItemSnapshots.receiptId, receiptId), eq(shoppingReceiptItemSnapshots.userId, user!.id))).run();
			tx.delete(shoppingPriceObservations)
				.where(and(eq(shoppingPriceObservations.receiptId, receiptId), eq(shoppingPriceObservations.userId, user!.id))).run();
			upsertReceiptLines(tx, { userId: user!.id, receiptId, storeName, purchasedAt, currency, lines, createdAt: updatedAt, deletedProductNames });
		});
	} catch (failure) {
		if (failure instanceof ShoppingApiError) return failure.toResponse();
		throw failure;
	}
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency });
};

// Deletes the receipt with its price observations and snapshots; catalog products stay.
export const DELETE: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const receiptId = event.params.id;
	const deleted = db.transaction(tx => {
		const receipt = tx.select({ id: shoppingReceipts.id }).from(shoppingReceipts)
			.where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).get();
		if (!receipt) return null;
		const prices = tx.delete(shoppingPriceObservations)
			.where(and(eq(shoppingPriceObservations.receiptId, receiptId), eq(shoppingPriceObservations.userId, user!.id))).run().changes;
		const snapshots = tx.delete(shoppingReceiptItemSnapshots)
			.where(and(eq(shoppingReceiptItemSnapshots.receiptId, receiptId), eq(shoppingReceiptItemSnapshots.userId, user!.id))).run().changes;
		tx.delete(shoppingReceipts).where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).run();
		return { prices, snapshots };
	});
	if (!deleted) return shoppingError('receipt_not_found', 404);
	return Response.json({ ok: true, receiptId, removedPrices: deleted.prices, removedSnapshots: deleted.snapshots });
};
