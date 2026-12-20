import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingPriceObservations, shoppingReceipts, shoppingReceiptItemSnapshots } from '#lib/db/schema';
import { and, eq } from 'drizzle-orm';
import { parseShoppingCurrency, sumMoney } from '#lib/shoppingMoney';
import { normalizeShoppingProductName } from '#lib/shoppingVoiceParser';
import { ShoppingApiError, shoppingError } from '#lib/shoppingErrors';
import { RECEIPT_NUMBER_MAX, upsertReceiptLines, validateReceiptBody, type CategoryConflict } from '#lib/server/shoppingReceipts';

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
	let categoryConflicts: CategoryConflict[] = [];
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
			categoryConflicts = upsertReceiptLines(tx, { userId: user!.id, receiptId, storeName, purchasedAt, currency, lines, createdAt: updatedAt, deletedProductNames, language: parsed.value.language, source: parsed.value.source });
		});
	} catch (failure) {
		if (failure instanceof ShoppingApiError) return failure.toResponse();
		throw failure;
	}
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency, ...(categoryConflicts.length ? { categoryConflicts } : {}) });
};

/**
 * Changes only the receipt number (sent as a string, or null to clear it); the
 * lines, prices, store and date stay. Store, date and lines change through PUT,
 * which rewrites the price observations with them.
 */
export const PATCH: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const receiptId = event.params.id;
	const body = await event.request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== 'object' || Array.isArray(body) || body.receiptNumber === undefined) return shoppingError('invalid_receipt', 400);
	if (body.receiptNumber !== null && (typeof body.receiptNumber !== 'string' || body.receiptNumber.trim().length > RECEIPT_NUMBER_MAX)) return shoppingError('invalid_receipt', 400, { field: 'receiptNumber' });
	const existing = receiptId ? ownReceipt(receiptId, user!.id) : undefined;
	if (!existing) return shoppingError('receipt_not_found', 404);
	const receiptNumber = typeof body.receiptNumber === 'string' ? body.receiptNumber.trim() || null : null;
	db.update(shoppingReceipts).set({ receiptNumber }).where(and(eq(shoppingReceipts.id, receiptId), eq(shoppingReceipts.userId, user!.id))).run();
	return Response.json({ ok: true, receiptId, receiptNumber });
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
