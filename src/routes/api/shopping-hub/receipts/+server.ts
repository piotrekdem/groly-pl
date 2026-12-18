import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingReceipts } from '#lib/db/schema';
import { sumMoney } from '#lib/shoppingMoney';
import { ShoppingApiError, shoppingError } from '#lib/shoppingErrors';
import { upsertReceiptLines, validateReceiptBody } from '#lib/server/shoppingReceipts';

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const parsed = validateReceiptBody(await event.request.json().catch(() => null));
	if (!parsed.ok) return shoppingError(parsed.code, 400, parsed.details);
	const { storeName, purchasedAt, lines } = parsed.value;
	const currency = parsed.value.currency ?? 'EUR';
	const receiptId = generateId(16);
	const createdAt = Date.now();
	// Each line price is the amount paid for that line; the total is rounded to cents.
	const total = sumMoney(lines.map(line => line.price));
	try {
		db.transaction(tx => {
			tx.insert(shoppingReceipts).values({
				id: receiptId, userId: user!.id, storeName, purchasedAt, total,
				currency, source: 'manual', status: 'confirmed', createdAt
			}).run();
			upsertReceiptLines(tx, { userId: user!.id, receiptId, storeName, purchasedAt, currency, lines, createdAt });
		});
	} catch (failure) {
		if (failure instanceof ShoppingApiError) return failure.toResponse();
		throw failure;
	}
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency }, { status: 201 });
};
