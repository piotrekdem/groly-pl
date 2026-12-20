import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingPriceObservations, shoppingReceiptItemSnapshots, shoppingReceipts } from '#lib/db/schema';
import { and, count, eq } from 'drizzle-orm';
import { sumMoney } from '#lib/shoppingMoney';
import { ShoppingApiError, shoppingError } from '#lib/shoppingErrors';
import { upsertReceiptLines, validateReceiptBody, type CategoryConflict } from '#lib/server/shoppingReceipts';
import { recordStoreTemplate, validateStoreLayout } from '#lib/server/receiptTemplates';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The receipt this user already saved with the same idempotency key, if any. */
function storedRequest(tx: Tx | typeof db, userId: string, clientRequestId: string) {
	const receipt = tx.select().from(shoppingReceipts)
		.where(and(eq(shoppingReceipts.userId, userId), eq(shoppingReceipts.clientRequestId, clientRequestId))).get();
	if (!receipt) return null;
	const prices = tx.select({ n: count() }).from(shoppingPriceObservations)
		.where(and(eq(shoppingPriceObservations.receiptId, receipt.id), eq(shoppingPriceObservations.userId, userId))).get()?.n ?? 0;
	const snapshots = tx.select({ n: count() }).from(shoppingReceiptItemSnapshots)
		.where(and(eq(shoppingReceiptItemSnapshots.receiptId, receipt.id), eq(shoppingReceiptItemSnapshots.userId, userId))).get()?.n ?? 0;
	return { ok: true, receiptId: receipt.id, itemCount: prices + snapshots, total: receipt.total, currency: receipt.currency, source: receipt.source, duplicate: true };
}

const isUniqueViolation = (failure: unknown) =>
	typeof failure === 'object' && failure !== null && (failure as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE';

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const userId = user!.id;
	const body = await event.request.json().catch(() => null);
	const parsed = validateReceiptBody(body);
	if (!parsed.ok) return shoppingError(parsed.code, 400, parsed.details);
	const { storeName, purchasedAt, lines, clientRequestId, source, receiptNumber = null } = parsed.value;
	// A scanned photo's layout, sent back once the user confirmed the receipt: learnt for the store.
	const layout = source === 'ocr' || source === 'qr' ? validateStoreLayout((body as Record<string, unknown>).layout) : null;
	const currency = parsed.value.currency ?? 'EUR';
	const receiptId = generateId(16);
	const createdAt = Date.now();
	// Each line price is the amount paid for that line; the total is rounded to cents.
	const total = sumMoney(lines.map(line => line.price));
	let existing: ReturnType<typeof storedRequest> = null;
	let categoryConflicts: CategoryConflict[] = [];
	try {
		existing = db.transaction(tx => {
			// A retried save (same key, same user) returns the first receipt instead of a copy.
			const stored = clientRequestId ? storedRequest(tx, userId, clientRequestId) : null;
			if (stored) return stored;
			tx.insert(shoppingReceipts).values({
				id: receiptId, userId, storeName, purchasedAt, total,
				currency, source, status: 'confirmed', createdAt, clientRequestId, receiptNumber
			}).run();
			categoryConflicts = upsertReceiptLines(tx, { userId, receiptId, storeName, purchasedAt, currency, lines, createdAt, language: parsed.value.language, source: parsed.value.source });
			if (layout) recordStoreTemplate(tx, userId, layout, createdAt);
			return null;
		});
	} catch (failure) {
		if (failure instanceof ShoppingApiError) return failure.toResponse();
		// Another request with the same key won the race: answer with its receipt.
		const stored = clientRequestId && isUniqueViolation(failure) ? storedRequest(db, userId, clientRequestId) : null;
		if (stored) return Response.json(stored);
		throw failure;
	}
	if (existing) return Response.json(existing);
	// Products whose category differs from the receipt's department: the user decides (keep / change).
	return Response.json({ ok: true, receiptId, itemCount: lines.length, total, currency, source, ...(categoryConflicts.length ? { categoryConflicts } : {}) }, { status: 201 });
};
