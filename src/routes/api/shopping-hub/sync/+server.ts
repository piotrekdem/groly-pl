import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingProductBarcodes } from '#lib/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { findMatchingShoppingProduct } from '#lib/server/shopping-product-matcher';
import { shoppingError } from '#lib/shoppingErrors';
import { loadSharingAccess } from '#lib/server/shoppingSharingAccess';
import { catalogEntries, entriesFor, namesByProduct, setManualName, syncAutomaticNames, userProductLocale } from '#lib/server/shoppingProductNames';
import { detectProductNameLocale } from '#lib/productNames/translate';

type ImportResult = { ok: true; synced: number; matched: number; skippedBarcodes: number };

/**
 * Copies products from catalogs shared with the user into the user's own catalog.
 * Runs only when the user presses the import button (POST); GET previews the
 * counts without writing anything. EAN codes are copied only to products created
 * by the import or already linked by the same EAN, never to a name-only match.
 */
function importSharedCatalog(userId: string, listId: string, dryRun: boolean): ImportResult | Response {
	const loaded = loadSharingAccess(userId, listId);
	if (!loaded.ok) return shoppingError(loaded.code, loaded.status);
	const owners = loaded.access.owners('catalog');
	const result: ImportResult = { ok: true, synced: 0, matched: 0, skippedBarcodes: 0 };
	if (!owners.length) return result;
	const products = db.select().from(shoppingProducts).where(inArray(shoppingProducts.userId, owners)).all();
	const codes = db.select().from(shoppingProductBarcodes).where(inArray(shoppingProductBarcodes.userId, owners)).all();
	const ownProducts = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, userId)).all();
	const ownCodes = db.select().from(shoppingProductBarcodes).where(eq(shoppingProductBarcodes.userId, userId)).all();
	// Own base and alternative names: "Lait" from a shared catalog matches the own "Mleko".
	const ownEntries = catalogEntries(db, userId);
	const sourceNames = namesByProduct(db, owners, products.map(product => product.id));
	const fallbackLocale = userProductLocale(db, userId);
	const now = Date.now();
	db.transaction(tx => {
		for (const source of products) {
			const sourceBarcodes = [...new Set([
				...codes.filter(row => row.productId === source.id).map(row => row.barcode),
				...(source.barcode ? [source.barcode] : [])
			])];
			let target = ownProducts.find(product => sourceBarcodes.some(code =>
				ownCodes.some(row => row.barcode === code && row.productId === product.id) || product.barcode === code
			));
			let nameOnly = false;
			if (!target) {
				target = findMatchingShoppingProduct(ownEntries, { name: source.name, brand: source.brand, unit: source.unit, barcode: null })?.product;
				nameOnly = !!target;
			}
			if (target) result.matched++;
			else {
				const id = generateId(16);
				const nameLocale = source.nameLocale ?? detectProductNameLocale(source.name, fallbackLocale);
				target = { id, userId, name: source.name, nameLocale, brand: source.brand, unit: source.unit, barcode: null, createdAt: now, updatedAt: now, category: null, categorySource: null };
				const created = target;
				// Names the owner typed by hand are copied as the user's own manual names;
				// automatic ones are rebuilt from the local dictionary.
				const copied = (sourceNames.get(source.id) ?? []).filter(row => row.source === 'manual' && row.locale !== nameLocale);
				if (!dryRun) {
					tx.insert(shoppingProducts).values(created).run();
					for (const row of copied) setManualName(tx, userId, id, row.locale, row.name, now);
					syncAutomaticNames(tx, userId, created, { entries: ownEntries, now });
				}
				ownProducts.push(created);
				ownEntries.push(...entriesFor(created, copied));
				result.synced++;
			}
			for (const barcode of sourceBarcodes) {
				const linked = ownCodes.some(row => row.barcode === barcode && row.productId === target!.id) || target.barcode === barcode;
				if (linked) continue;
				const conflict = ownCodes.some(row => row.barcode === barcode) || ownProducts.some(product => product.barcode === barcode);
				if (conflict || nameOnly) { result.skippedBarcodes++; continue; }
				if (!dryRun) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId, productId: target.id, barcode, createdAt: now }).onConflictDoNothing().run();
				ownCodes.push({ id: '', userId, productId: target.id, barcode, createdAt: now });
			}
		}
	});
	return result;
}

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const result = importSharedCatalog(user!.id, (event.url.searchParams.get('listId') ?? '').trim(), true);
	return result instanceof Response ? result : Response.json({ ...result, dryRun: true });
};

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => ({}));
	const listId = typeof body?.listId === 'string' ? body.listId.trim() : '';
	const result = importSharedCatalog(user!.id, listId, false);
	return result instanceof Response ? result : Response.json(result);
};
