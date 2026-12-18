import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { lists, listMembers, users, shoppingProducts, shoppingProductBarcodes } from '#lib/db/schema';
import { shoppingError } from '#lib/shoppingErrors';
import { and, eq, inArray } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';

type Consent = { participants?: boolean; global?: boolean };
function readSharing(value: string | null) {
	try {
		const parsed = value ? JSON.parse(value) : {};
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.shoppingSharing ?? {} : {};
	} catch { return {}; }
}

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => ({}));
	const listId = typeof body?.listId === 'string' ? body.listId.trim() : '';
	const participantIds = new Set<string>();
	if (listId) {
		const list = db.select({ id: lists.id, ownerId: lists.ownerId, kind: lists.kind }).from(lists).where(eq(lists.id, listId)).get();
		if (!list || list.kind !== 'shopping') return shoppingError('list_not_found', 404);
		const member = db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.userId, user!.id), eq(listMembers.status, 'accepted'))).get();
		if (list.ownerId !== user!.id && !member) return shoppingError('forbidden', 403);
		participantIds.add(list.ownerId);
		for (const row of db.select({ userId: listMembers.userId }).from(listMembers)
			.where(and(eq(listMembers.listId, listId), eq(listMembers.status, 'accepted'))).all()) participantIds.add(row.userId);
	}
	participantIds.delete(user!.id);
	const accounts = db.select({ id: users.id, settings: users.settings }).from(users).all();
	const owners = accounts.filter(account => {
		const consent = readSharing(account.settings).catalog as Consent | undefined;
		return (participantIds.has(account.id) && consent?.participants === true) || consent?.global === true;
	}).map(account => account.id);
	if (!owners.length) return Response.json({ ok: true, synced: 0, matched: 0, skippedBarcodes: 0 });
	const products = db.select().from(shoppingProducts).where(inArray(shoppingProducts.userId, owners)).all();
	const codes = db.select().from(shoppingProductBarcodes).where(inArray(shoppingProductBarcodes.userId, owners)).all();
	const ownProducts = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).all();
	const ownCodes = db.select().from(shoppingProductBarcodes).where(eq(shoppingProductBarcodes.userId, user!.id)).all();
	const now = Date.now();
	let synced = 0, matched = 0, skippedBarcodes = 0;
	db.transaction(tx => {
		for (const source of products) {
			const sourceBarcodes = [...new Set([
				...codes.filter(row => row.productId === source.id).map(row => row.barcode),
				...(source.barcode ? [source.barcode] : [])
			])];
			let target = ownProducts.find(product => sourceBarcodes.some(code =>
				ownCodes.some(row => row.barcode === code && row.productId === product.id) || product.barcode === code
			));
			if (!target) target = findMatchingShoppingProduct(ownProducts, {
				name: source.name, brand: source.brand, unit: source.unit, barcode: null
			});
			if (target) matched++;
			else {
				const id = generateId(16);
				tx.insert(shoppingProducts).values({
					id, userId: user!.id, name: source.name, brand: source.brand, unit: source.unit,
					barcode: null, createdAt: now, updatedAt: now
				}).run();
				target = { id, userId: user!.id, name: source.name, brand: source.brand, unit: source.unit, barcode: null, createdAt: now, updatedAt: now };
				ownProducts.push(target);
				synced++;
			}
			for (const barcode of sourceBarcodes) {
				const conflict = ownCodes.find(row => row.barcode === barcode && row.productId !== target!.id) ||
					ownProducts.find(product => product.barcode === barcode && product.id !== target!.id);
				if (conflict) { skippedBarcodes++; continue; }
				if (!ownCodes.some(row => row.barcode === barcode && row.productId === target!.id) && target.barcode !== barcode) {
					tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: target.id, barcode, createdAt: now }).onConflictDoNothing().run();
					ownCodes.push({ id: '', userId: user!.id, productId: target.id, barcode, createdAt: now });
				}
			}
		}
	});
	return Response.json({ ok: true, synced, matched, skippedBarcodes });
};
