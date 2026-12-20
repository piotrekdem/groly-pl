import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { generateId } from '#lib/auth';
import { db } from '#lib/db';
import { shoppingProducts, shoppingPriceObservations, shoppingReceipts, shoppingProductBarcodes, shoppingReceiptItemSnapshots, shoppingProductNames, shoppingStoreItemCodes } from '#lib/db/schema';
import { storeItemStoreKey } from '#lib/receipts/storeItemCode';
import { and, desc, eq } from 'drizzle-orm';
import { detectProductNameLocale } from '#lib/productNames/translate';
import { catalogEntries, ensureAutomaticNames, findNameConflict, isProductNameLocale, namesByProduct, syncAutomaticNames, toNameDtos, userProductLocale } from '#lib/server/shoppingProductNames';
import { parseShoppingCurrency, roundMoney } from '#lib/shoppingMoney';
import { shoppingError } from '#lib/shoppingErrors';
import { BARCODE_PATTERN, findProductByBarcode, validatePurchasedAt } from '#lib/server/shoppingReceipts';

export const GET: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	// Fills missing automatic names; writes nothing when everything is up to date.
	db.transaction(tx => { ensureAutomaticNames(tx, user!.id); });
	const names = namesByProduct(db, [user!.id], undefined, { receiptNames: true });
	const products = db.select().from(shoppingProducts).where(eq(shoppingProducts.userId, user!.id)).orderBy(shoppingProducts.name).all();
	const prices = db.select().from(shoppingPriceObservations).where(eq(shoppingPriceObservations.userId, user!.id)).orderBy(desc(shoppingPriceObservations.purchasedAt), desc(shoppingPriceObservations.createdAt), desc(shoppingPriceObservations.id)).all();
	const barcodes = db.select().from(shoppingProductBarcodes).where(eq(shoppingProductBarcodes.userId, user!.id)).all();
	const storeCodes = db.select().from(shoppingStoreItemCodes).where(eq(shoppingStoreItemCodes.userId, user!.id)).orderBy(shoppingStoreItemCodes.storeKey, shoppingStoreItemCodes.code).all();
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
			// Shop article codes, with the store as the user's receipts spell it ("ARAVIE: MO88203").
			const codes = storeCodes.filter(row => row.productId === product.id).map(row => ({
				store: history.find(price => storeItemStoreKey(price.storeName) === row.storeKey)?.storeName ?? row.storeKey.toUpperCase(),
				code: row.code
			}));
			// Names printed on receipts are only for finding the product (search), never shown as its name.
			const receiptNames = (names.get(product.id) ?? []).filter(row => row.source === 'receipt').map(row => row.name);
			return { ...product, names: toNameDtos(names.get(product.id)), receiptNames, storeCodes: codes, barcodes: [...new Set([...barcodes.filter(code => code.productId === product.id).map(code => code.barcode), ...(product.barcode ? [product.barcode] : [])])], latestPrice: history[0] ?? null, priceHistory: history };
		}),
		receipts: receipts.map(receipt => ({
			...receipt,
			itemCount: (pricesByReceipt.get(receipt.id) ?? []).length + snapshots.filter(item => item.receiptId === receipt.id).length,
			items: [...(pricesByReceipt.get(receipt.id) ?? []).map(price => ({
				...price,
				productName: productById.get(price.productId)?.name ?? null
			})), ...snapshots.filter(item => item.receiptId === receipt.id).map(item => ({ ...item, productName: item.productName, productId: null }))]
		})),
		stats: {
			productCount: products.length,
			priceCount: prices.length,
			receiptCount: receipts.length
		}
	});
};

function textField(value: unknown, max: number): { ok: boolean; value: string | null } {
	if (value === undefined || value === null) return { ok: true, value: null };
	if (typeof value !== 'string' || value.trim().length > max) return { ok: false, value: null };
	return { ok: true, value: value.trim() || null };
}

/** Optional base-name language from the request body; undefined = not sent. */
function nameLocaleField(value: unknown): { ok: boolean; value: ReturnType<typeof userProductLocale> | undefined } {
	if (value === undefined || value === null || value === '') return { ok: true, value: undefined };
	return isProductNameLocale(value) ? { ok: true, value } : { ok: false, value: undefined };
}

export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return shoppingError('invalid_request', 400);
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const brand = textField(body.brand, 120);
	const unit = textField(body.unit, 80);
	if (!name || name.length > 160 || !brand.ok || !unit.ok) return shoppingError('invalid_product', 400);
	const requestedLocale = nameLocaleField(body.nameLocale);
	if (!requestedLocale.ok) return shoppingError('invalid_name_locale', 400);
	if (body.barcode != null && typeof body.barcode !== 'string') return shoppingError('invalid_barcode', 400);
	const barcode = typeof body.barcode === 'string' ? body.barcode.trim() || null : null;
	if (barcode && !BARCODE_PATTERN.test(barcode)) return shoppingError('invalid_barcode', 400);

	// A known EAN identifies the product: return it instead of creating a duplicate.
	const barcodeMatch = barcode ? findProductByBarcode(db, user!.id, barcode) : undefined;
	if (barcodeMatch) return Response.json({ ...barcodeMatch, matched: true }, { status: 200 });

	// Same (or near-identical) name: never create a duplicate and never attach a new
	// EAN to a product that matched only by name. The client decides what to do.
	// Alternative names (PL/FR/EN/DE) count too: "Lait" finds the product "Mleko".
	const entries = catalogEntries(db, user!.id);
	const nameMatch = findNameConflict(entries, name, { id: '', brand: brand.value, unit: unit.value });
	if (nameMatch) {
		return shoppingError(barcode ? 'barcode_name_conflict' : 'duplicate_product_name', 409, { productId: nameMatch.id, productName: nameMatch.name });
	}

	const ts = Date.now();
	const id = generateId(16);
	const nameLocale = requestedLocale.value ?? detectProductNameLocale(name, userProductLocale(db, user!.id));
	const product = { id, userId: user!.id, name, nameLocale, brand: brand.value, barcode: null, unit: unit.value, createdAt: ts, updatedAt: ts, category: null, categorySource: null };
	try {
		db.transaction(tx => {
			tx.insert(shoppingProducts).values(product).run();
			if (barcode) tx.insert(shoppingProductBarcodes).values({ id: generateId(16), userId: user!.id, productId: id, barcode, createdAt: ts }).run();
			syncAutomaticNames(tx, user!.id, product, { rows: [], entries, now: ts });
		});
	} catch {
		// Unique (user_id, barcode) index: another request registered the code first.
		return shoppingError('barcode_conflict', 409);
	}
	const names = toNameDtos(namesByProduct(db, [user!.id], [id]).get(id));
	return Response.json({ id, name, nameLocale, names, brand: brand.value, barcode, barcodes: barcode ? [barcode] : [], unit: unit.value, createdAt: ts, updatedAt: ts }, { status: 201 });
};

export const PUT: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	if (!body || typeof body !== 'object' || Array.isArray(body)) return shoppingError('invalid_request', 400);
	const id = typeof body.id === 'string' ? body.id.trim() : '';
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const brand = textField(body.brand, 120);
	const unit = textField(body.unit, 80);
	if (!id || !name || name.length > 160 || !brand.ok || !unit.ok) return shoppingError('invalid_product', 400);
	const requestedLocale = nameLocaleField(body.nameLocale);
	if (!requestedLocale.ok) return shoppingError('invalid_name_locale', 400);
	const rawPrice = body.price;
	const hasPrice = rawPrice !== undefined && rawPrice !== null && String(rawPrice).trim() !== '';
	const price = hasPrice ? roundMoney(Number(String(rawPrice).trim().replace(',', '.'))) : null;
	// A manually added product price must be greater than zero.
	if (hasPrice && (!Number.isFinite(Number(String(rawPrice).trim().replace(',', '.'))) || price! <= 0 || price! > 1000000)) return shoppingError('invalid_price', 400);
	const currency = body.currency == null || body.currency === '' ? 'EUR' : parseShoppingCurrency(body.currency);
	if (!currency) return shoppingError('invalid_currency', 400);
	const purchasedAt = body.purchasedAt == null || body.purchasedAt === '' ? Date.now() : validatePurchasedAt(body.purchasedAt);
	if (purchasedAt === null) return shoppingError('invalid_date', 400);
	const storeName = typeof body.storeName === 'string' ? body.storeName.trim().slice(0, 100) || null : null;

	const product = db.select().from(shoppingProducts)
		.where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).get();
	if (!product) return shoppingError('product_not_found', 404);
	const entries = catalogEntries(db, user!.id, id);
	const duplicate = findNameConflict(entries, name, { id, brand: brand.value, unit: unit.value });
	if (duplicate) return shoppingError('duplicate_product_name', 409, { productId: duplicate.id, productName: duplicate.name });

	const ts = Date.now();
	const nameLocale = requestedLocale.value ?? product.nameLocale ?? detectProductNameLocale(name, userProductLocale(db, user!.id));
	db.transaction(tx => {
		// Same row, same id: EAN codes and price history stay attached.
		tx.update(shoppingProducts).set({ name, nameLocale, brand: brand.value, unit: unit.value, updatedAt: ts })
			.where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).run();
		syncAutomaticNames(tx, user!.id, { ...product, name, nameLocale, brand: brand.value, unit: unit.value, updatedAt: ts }, { entries, now: ts });
		if (hasPrice) tx.insert(shoppingPriceObservations).values({
			id: generateId(16), userId: user!.id, productId: id, receiptId: null,
			storeName, price: price!, quantity: 1, unit: unit.value, currency, purchasedAt, createdAt: ts
		}).run();
	});
	const names = toNameDtos(namesByProduct(db, [user!.id], [id]).get(id));
	return Response.json({ ok: true, id, name, nameLocale, names, brand: brand.value, unit: unit.value, priceAdded: hasPrice });
};

export const DELETE: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const body = await event.request.json().catch(() => null);
	const id = typeof body?.id === 'string' ? body.id.trim() : '';
	if (!id) return shoppingError('invalid_request', 400);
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
		tx.delete(shoppingProductNames).where(and(eq(shoppingProductNames.productId, id), eq(shoppingProductNames.userId, user!.id))).run();
		tx.delete(shoppingProducts).where(and(eq(shoppingProducts.id, id), eq(shoppingProducts.userId, user!.id))).run();
		return true;
	});
	if (!deleted) return shoppingError('product_not_found', 404);
	return Response.json({ ok: true, id });
};
