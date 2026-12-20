import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('#lib/db', async () => {
	const { default: Database } = await import('better-sqlite3');
	const { drizzle } = await import('drizzle-orm/better-sqlite3');
	const { migrate } = await import('drizzle-orm/better-sqlite3/migrator');
	const schema = await import('#lib/db/schema');
	const sqlite = new Database(':memory:');
	sqlite.pragma('foreign_keys = ON');
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: './src/lib/db/migrations' });
	return { db, sqlite };
});

import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { localizedProductName } from '#lib/productNames/display';
import { normalizeProductText } from '#lib/productText';
import * as hubRoute from '../../routes/api/shopping-hub/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as receiptRoute from '../../routes/api/shopping-hub/receipts/[id]/+server';
import * as categoryRoute from '../../routes/api/shopping-hub/category/+server';
import * as reviewRoute from '../../routes/api/shopping-hub/catalog-review/+server';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';

function event(session: string, method: string, body?: unknown, params: Record<string, string> = {}) {
	const url = new URL('/api/shopping-hub/receipts', 'http://localhost');
	return {
		params, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}

let session: string;
const purchasedAt = Date.UTC(2026, 11, 18, 17, 45);
const hub = async () => (await hubRoute.GET(event(session, 'GET'))).json();
const createReceipt = (body: Record<string, unknown>) => receiptsRoute.POST(event(session, 'POST', { storeName: 'Lidl', purchasedAt, ...body }));

let bob: string;
const asBob = (body: Record<string, unknown>) => receiptsRoute.POST(event(bob, 'POST', { storeName: 'Lidl', purchasedAt, ...body }));
const json = async (response: Response) => ({ status: response.status, ...(await response.json()) });
const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const productId = async (s: string, name: string) => {
	const { products } = await (await hubRoute.GET(event(s, 'GET'))).json();
	return products.find((product: { name: string }) => product.name === name).id as string;
};

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	await createUser('alice', 'Password123');
	session = (await login('alice', 'Password123'))!.sessionId;
	await createUser('bob', 'Password123');
	bob = (await login('bob', 'Password123'))!.sessionId;
});

describe('receipt save idempotency (clientRequestId)', () => {
	const key = '7d2f3c1e-0b4a-4c55-9a3e-5b9f0c2d1e44';

	it('returns the stored receipt when the same save is retried', async () => {
		const first = await json(await createReceipt({ clientRequestId: key, source: 'ocr', currency: 'PLN', items: [{ name: 'Chleb', price: 4.5 }, { name: 'Mleko', price: 3.2 }] }));
		expect(first).toMatchObject({ status: 201, total: 7.7, itemCount: 2, source: 'ocr' });
		const retry = await json(await createReceipt({ clientRequestId: key, source: 'ocr', currency: 'PLN', items: [{ name: 'Chleb', price: 4.5 }, { name: 'Mleko', price: 3.2 }] }));
		expect(retry).toMatchObject({ status: 200, receiptId: first.receiptId, total: 7.7, itemCount: 2, currency: 'PLN', duplicate: true });
		expect(count('shopping_receipts')).toBe(1);
		expect(count('shopping_price_observations')).toBe(2);
		expect(count('shopping_products')).toBe(2);
	});

	it('saves receipts without a key every time, and different keys separately', async () => {
		await createReceipt({ items: [{ name: 'Chleb', price: 4 }] });
		await createReceipt({ items: [{ name: 'Chleb', price: 4 }] });
		await createReceipt({ clientRequestId: `${key}-a`, items: [{ name: 'Chleb', price: 4 }] });
		await createReceipt({ clientRequestId: `${key}-b`, items: [{ name: 'Chleb', price: 4 }] });
		expect(count('shopping_receipts')).toBe(4);
	});

	it('scopes the key to the user: the same key from another user creates their own receipt', async () => {
		const alice = await json(await createReceipt({ clientRequestId: key, items: [{ name: 'Chleb', price: 4 }] }));
		const other = await json(await asBob({ clientRequestId: key, items: [{ name: 'Ser', price: 9 }] }));
		expect(other).toMatchObject({ status: 201, total: 9 });
		expect(other.receiptId).not.toBe(alice.receiptId);
		expect(other.duplicate).toBeUndefined();
		const { receipts } = await (await hubRoute.GET(event(bob, 'GET'))).json();
		expect(receipts.map((receipt: { id: string }) => receipt.id)).toEqual([other.receiptId]);
	});

	it('does not store anything when a retried key comes with an invalid body', async () => {
		expect(await json(await createReceipt({ clientRequestId: 'short', items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt', field: 'clientRequestId' });
		expect(await json(await createReceipt({ clientRequestId: 'zły klucz z spacją', items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt' });
		expect(count('shopping_receipts')).toBe(0);
	});
});

describe('receipt source', () => {
	it.each(['ocr', 'qr', 'pdf', 'manual'])('stores source %s', async (source) => {
		const created = await json(await createReceipt({ source, items: [{ name: 'Chleb', price: 4 }] }));
		expect(created).toMatchObject({ status: 201, source });
		const { receipts } = await hub();
		expect(receipts[0]).toMatchObject({ id: created.receiptId, source });
	});

	it('defaults to manual and rejects unknown sources', async () => {
		expect(await json(await createReceipt({ items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 201, source: 'manual' });
		expect(await json(await createReceipt({ source: 'scanner', items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt', field: 'source' });
		expect(count('shopping_receipts')).toBe(1);
	});
});

describe('receipt line productId', () => {
	it('stores the price on the chosen product even when the name differs', async () => {
		await createReceipt({ items: [{ name: 'Masło extra', price: 7.99 }] });
		const butter = await productId(session, 'Masło extra');
		const created = await json(await createReceipt({ source: 'ocr', items: [{ name: 'MASLO EXTRA 200G', price: 8.49, productId: butter }] }));
		expect(created.status).toBe(201);
		const { products } = await hub();
		expect(products).toHaveLength(1);
		expect(products[0].priceHistory.map((price: { price: number }) => price.price).sort()).toEqual([7.99, 8.49]);
	});

	it('attaches a new EAN to the chosen product and rejects an EAN of another product', async () => {
		await createReceipt({ items: [{ name: 'Chleb', price: 4, barcode: '5900000000017' }, { name: 'Masło', price: 7 }] });
		const butter = await productId(session, 'Masło');
		expect((await createReceipt({ items: [{ name: 'MASLO', price: 7, productId: butter, barcode: '5900000000024' }] })).status).toBe(201);
		const { products } = await hub();
		expect(products.find((product: { id: string }) => product.id === butter).barcodes).toEqual(['5900000000024']);
		expect(await json(await createReceipt({ items: [{ name: 'MASLO', price: 7, productId: butter, barcode: '5900000000017' }] }))).toMatchObject({ status: 409, error: 'barcode_conflict', line: 0 });
	});

	it('rejects another user\'s or a missing productId without storing the receipt', async () => {
		await asBob({ items: [{ name: 'Ser bob', price: 9 }] });
		const foreign = await productId(bob, 'Ser bob');
		expect(await json(await createReceipt({ items: [{ name: 'Chleb', price: 4 }, { name: 'Ser', price: 9, productId: foreign }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line', line: 1, field: 'productId' });
		expect(await json(await createReceipt({ items: [{ name: 'Ser', price: 9, productId: 'missing-product' }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line', line: 0, field: 'productId' });
		expect(await json(await createReceipt({ items: [{ name: 'Ser', price: 9, productId: 42 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line', field: 'productId' });
		const { receipts, products } = await hub();
		expect(receipts).toHaveLength(0);
		expect(products).toHaveLength(0);
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_price_observations WHERE product_id = ?').get(foreign)).toEqual({ n: 1 });
	});
});

describe('discounted lines', () => {
	it('stores the price actually paid after the discount, rounded to cents', async () => {
		const created = await json(await createReceipt({ source: 'ocr', currency: 'PLN', items: [
			{ name: 'Kawa', price: 24.99, discount: 5 },
			{ name: 'Ser', price: 0.3, discount: 0.1, quantity: 0.25, unit: 'kg' },
			{ name: 'Chleb', price: 4 }
		] }));
		expect(created).toMatchObject({ status: 201, total: 24.19 });
		const { products, receipts } = await hub();
		const paid = Object.fromEntries(products.map((product: { name: string; latestPrice: { price: number; quantity: number } }) => [product.name, product.latestPrice]));
		expect(paid.Kawa).toMatchObject({ price: 19.99 });
		expect(paid.Ser).toMatchObject({ price: 0.2, quantity: 0.25 });
		expect(paid.Chleb).toMatchObject({ price: 4 });
		expect(receipts[0].total).toBe(24.19);
	});

	it('keeps the existing date and quantity rules and rejects invalid discounts', async () => {
		expect(await json(await createReceipt({ items: [{ name: 'Kawa', price: 5, discount: 6 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line', field: 'discount' });
		expect(await json(await createReceipt({ items: [{ name: 'Kawa', price: 5, discount: -1 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line', field: 'discount' });
		expect(await json(await createReceipt({ items: [{ name: 'Kawa', price: 5, discount: '1' }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line' });
		expect(await json(await createReceipt({ items: [{ name: 'Kawa', price: 5, discount: 1, quantity: 0 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt_line' });
		expect(await json(await createReceipt({ purchasedAt: Date.UTC(1999, 0, 1), items: [{ name: 'Kawa', price: 5, discount: 1 }] }))).toMatchObject({ status: 400, error: 'invalid_date' });
		expect(await json(await createReceipt({ items: [{ name: 'Gratis', price: 5, discount: 5 }] }))).toMatchObject({ status: 201, total: 0 });
		expect(count('shopping_receipts')).toBe(1);
	});

	it('applies the discount when an existing receipt is edited', async () => {
		const { receiptId } = await (await createReceipt({ items: [{ name: 'Kawa', price: 24.99 }] })).json();
		expect(await json(await receiptRoute.PUT(event(session, 'PUT', { purchasedAt, items: [{ name: 'Kawa', price: 24.99, discount: 2.5 }] }, { id: receiptId })))).toMatchObject({ status: 200, total: 22.49 });
	});
});

describe('receipt number', () => {
	it('stores the trimmed number and returns it only to its owner', async () => {
		const created = await json(await createReceipt({ receiptNumber: '  0042/2026 ', source: 'pdf', items: [{ name: 'Chleb', price: 4 }] }));
		expect(created).toMatchObject({ status: 201, source: 'pdf' });
		const { receipts } = await hub();
		expect(receipts[0]).toMatchObject({ id: created.receiptId, receiptNumber: '0042/2026' });
		const forBob = await (await hubRoute.GET(event(bob, 'GET'))).json();
		expect(forBob.receipts).toEqual([]);
		const row = sqlite.prepare('SELECT receipt_number AS n FROM shopping_receipts WHERE id = ?').get(created.receiptId) as { n: string | null };
		expect(row.n).toBe('0042/2026');
	});

	it('is optional, and empty or missing numbers are stored as null', async () => {
		const plain = await json(await createReceipt({ items: [{ name: 'Chleb', price: 4 }] }));
		const empty = await json(await createReceipt({ receiptNumber: '   ', items: [{ name: 'Chleb', price: 4 }] }));
		const explicitNull = await json(await createReceipt({ receiptNumber: null, items: [{ name: 'Chleb', price: 4 }] }));
		const numbers = [plain, empty, explicitNull].map(created => (sqlite.prepare('SELECT receipt_number AS n FROM shopping_receipts WHERE id = ?').get(created.receiptId) as { n: string | null }).n);
		expect(numbers).toEqual([null, null, null]);
	});

	it('rejects a number that is not a string or longer than 64 characters', async () => {
		expect(await json(await createReceipt({ receiptNumber: 4521, items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt', field: 'receiptNumber' });
		expect(await json(await createReceipt({ receiptNumber: 'x'.repeat(65), items: [{ name: 'Chleb', price: 4 }] }))).toMatchObject({ status: 400, error: 'invalid_receipt', field: 'receiptNumber' });
		expect(count('shopping_receipts')).toBe(0);
	});

	it('keeps the number when a receipt is edited without it, and changes it when sent', async () => {
		const { receiptId } = await (await createReceipt({ receiptNumber: '4521', items: [{ name: 'Kawa', price: 5 }] })).json();
		const number = () => (sqlite.prepare('SELECT receipt_number AS n FROM shopping_receipts WHERE id = ?').get(receiptId) as { n: string | null }).n;
		await receiptRoute.PUT(event(session, 'PUT', { purchasedAt, items: [{ name: 'Kawa', price: 5 }] }, { id: receiptId }));
		expect(number()).toBe('4521');
		await receiptRoute.PUT(event(session, 'PUT', { purchasedAt, receiptNumber: '4522', items: [{ name: 'Kawa', price: 5 }] }, { id: receiptId }));
		expect(number()).toBe('4522');
		// Another user cannot touch it.
		const other = await receiptRoute.PUT(event(bob, 'PUT', { purchasedAt, receiptNumber: 'X', items: [{ name: 'Kawa', price: 5 }] }, { id: receiptId }));
		expect(other.status).toBe(404);
		expect(number()).toBe('4522');
	});

	it('changes only the number through PATCH, and clears it with null', async () => {
		const { receiptId } = await (await createReceipt({ receiptNumber: '4521', storeName: 'Lidl', items: [{ name: 'Kawa', price: 5 }] })).json();
		const row = () => sqlite.prepare('SELECT receipt_number AS n, store_name AS s, total AS t FROM shopping_receipts WHERE id = ?').get(receiptId) as { n: string | null; s: string | null; t: number };
		expect(await json(await receiptRoute.PATCH(event(session, 'PATCH', { receiptNumber: ' T-0325 ' }, { id: receiptId })))).toMatchObject({ status: 200, receiptNumber: 'T-0325' });
		expect(row()).toEqual({ n: 'T-0325', s: 'Lidl', t: 5 });
		expect(await json(await receiptRoute.PATCH(event(session, 'PATCH', { receiptNumber: 'x'.repeat(65) }, { id: receiptId })))).toMatchObject({ status: 400, field: 'receiptNumber' });
		expect((await receiptRoute.PATCH(event(session, 'PATCH', {}, { id: receiptId }))).status).toBe(400);
		expect((await receiptRoute.PATCH(event(bob, 'PATCH', { receiptNumber: 'X' }, { id: receiptId }))).status).toBe(404);
		await receiptRoute.PATCH(event(session, 'PATCH', { receiptNumber: null }, { id: receiptId }));
		expect(row().n).toBeNull();
	});
});

describe('product names read from receipts', () => {
	type HubProduct = { id: string; name: string; nameLocale: string | null; names: Array<{ locale: string; name: string; source: string }> };
	const products = async (): Promise<HubProduct[]> => (await hub()).products;
	const printed = (id: string) => (sqlite.prepare("SELECT name FROM shopping_product_names WHERE product_id = ? AND source = 'receipt' ORDER BY name").all(id) as Array<{ name: string }>).map(row => row.name);

	it('links a receipt name to the generic product of the local dictionary and remembers the printed name', async () => {
		await createReceipt({ language: 'fr', items: [{ name: 'TOMATE GRAPPE', price: 2.99 }, { name: 'POIVRON TRICOLORE FLOWPACK', price: 2.49 }] });
		let list = await products();
		const tomato = list.find(product => product.name === 'Tomates')!;
		expect(tomato).toMatchObject({ nameLocale: 'fr' });
		// The catalog shows the product in the app language (automatic names), never the printed name.
		expect(tomato.names.map(row => [row.locale, row.name])).toEqual([['pl', 'Pomidory'], ['en', 'Tomatoes'], ['de', 'Tomaten']]);
		expect(printed(tomato.id)).toEqual(['TOMATE GRAPPE']);
		expect(list.find(product => product.name === 'Poivron')).toBeTruthy();

		// The next receipt of another tomato goes to the same product.
		await createReceipt({ language: 'fr', items: [{ name: 'TOMATE GRAPPE', price: 3.1 }, { name: 'TOMATES CERISES 250G', price: 1.99 }] });
		list = await products();
		expect(list.filter(product => /tomat/iu.test(product.name))).toHaveLength(1);
		expect(printed(tomato.id)).toEqual(['TOMATE GRAPPE', 'TOMATES CERISES 250G']);
	});

	it('links a French receipt name to an existing Polish product (Pieczarki) as an alias', async () => {
		await createReceipt({ items: [{ name: 'Pieczarki', price: 6 }] });
		const mushrooms = await productId(session, 'Pieczarki');
		await createReceipt({ language: 'fr', items: [{ name: 'CHAMPIGNON DE PARIS', price: 1.89 }, { name: 'MAIS JEUNES GRAINS 1/2', price: 1.57 }] });
		const list = await products();
		expect(list.filter(product => product.name === 'Pieczarki')).toHaveLength(1);
		expect(printed(mushrooms)).toEqual(['CHAMPIGNON DE PARIS']);
		expect(list.find(product => product.name === 'Maïs doux')).toBeTruthy();
		// Another user's catalog is untouched.
		expect((await (await hubRoute.GET(event(bob, 'GET'))).json()).products).toEqual([]);
	});

	it('names an unknown product with the generic names the AI engine gave, keeping the printed name for matching', async () => {
		await createReceipt({ language: 'fr', items: [{ name: 'BRIOCH TRESS PUR BEUR', price: 3.2, names: { pl: 'Chałka maślana', fr: 'Brioche tressée', en: 'Plaited brioche', de: 'Hefezopf' } }] });
		const [brioche] = await products();
		expect(brioche).toMatchObject({ name: 'Brioche tressée', nameLocale: 'fr' });
		expect(brioche.names.map(row => [row.locale, row.name, row.source])).toEqual([['pl', 'Chałka maślana', 'auto'], ['en', 'Plaited brioche', 'auto'], ['de', 'Hefezopf', 'auto']]);
		expect(printed(brioche.id)).toEqual(['BRIOCH TRESS PUR BEUR']);
		await createReceipt({ language: 'fr', items: [{ name: 'BRIOCH TRESS PUR BEUR', price: 3.3 }] });
		expect(await products()).toHaveLength(1);
		expect((await json(await createReceipt({ items: [{ name: 'X', price: 1, names: { pl: 'x'.repeat(121) } }] })))).toMatchObject({ status: 400, field: 'names' });
		expect((await json(await createReceipt({ language: 'nl', items: [{ name: 'X', price: 1 }] })))).toMatchObject({ status: 400, field: 'language' });
	});

	const LECLERC = [
		{ name: 'AROME VANILLE', price: 2.15 }, { name: 'CHAMPIGNON DE PARIS', price: 1.89 }, { name: 'HACHE 5% 2X250G', price: 6.49 },
		{ name: 'MAIS JEUNES GRAINS 1/2', price: 1.57 }, { name: 'MERGUEZ X6', price: 4.2 }, { name: 'CORNICHON', price: 1.35 }
	];
	const POLISH = [
		['AROME VANILLE', 'Aromat waniliowy'], ['CHAMPIGNON DE PARIS', 'Pieczarki'], ['HACHE 5% 2X250G', 'Mięso mielone'],
		['MAIS JEUNES GRAINS 1/2', 'Kukurydza konserwowa'], ['MERGUEZ X6', 'Kiełbaski merguez'], ['CORNICHON', 'Ogórki konserwowe']
	];
	const shownInPolish = async () => {
		const list = await products();
		return POLISH.map(([printedName]) => {
			// A printed name equal to the generic one ("AROME VANILLE" = "Arôme vanille") needs no receipt row.
			const product = list.find(candidate => printed(candidate.id).includes(printedName) || normalizeProductText(candidate.name) === normalizeProductText(printedName));
			return [printedName, product ? localizedProductName(product, 'pl') : null];
		});
	};

	it('infers the language of a scanned E.Leclerc receipt saved without one and shows the dictionary names in Polish', async () => {
		const response = await createReceipt({ source: 'ocr', storeName: 'E.Leclerc', currency: 'EUR', items: LECLERC });
		expect(response.status).toBe(201);
		expect(await shownInPolish()).toEqual(POLISH);
		const list = await products();
		expect(list).toHaveLength(6);
		expect(list.every(product => product.nameLocale === 'fr')).toBe(true);
		// The printed text stays only as a receipt name, never shown as a product name.
		expect(list.flatMap(product => product.names.map(row => row.name))).not.toContain('CHAMPIGNON DE PARIS');
		expect(printed(list.find(product => product.name === 'Champignons')!.id)).toEqual(['CHAMPIGNON DE PARIS']);
		expect(printed(list.find(product => product.name === 'Cornichons')!.id)).toEqual(['CORNICHON']);
	});

	it('infers the language from the read names when neither the store nor the currency tells it (QR, AI fallback)', async () => {
		await createReceipt({ source: 'qr', storeName: null, currency: 'EUR', items: LECLERC });
		expect(await shownInPolish()).toEqual(POLISH);
		await createReceipt({ source: 'ocr', storeName: null, currency: 'EUR', items: [{ name: 'AROME VANILLE', price: 2.2 }] });
		expect(await products()).toHaveLength(6);
	});

	it('never renames lines typed by hand, even at a French store', async () => {
		await createReceipt({ storeName: 'E.Leclerc', currency: 'EUR', items: [{ name: 'AROME VANILLE', price: 2 }, { name: 'Cornichon', price: 1 }] });
		expect((await products()).map(product => product.name).sort()).toEqual(['AROME VANILLE', 'Cornichon']);
		await createReceipt({ source: 'import', storeName: 'E.Leclerc', currency: 'EUR', items: [{ name: 'MERGUEZ', price: 4 }] });
		expect((await products()).map(product => product.name)).toContain('MERGUEZ');
	});

	it('keeps names typed by hand as they are when no receipt language is sent', async () => {
		await createReceipt({ items: [{ name: 'Tomate grappe', price: 2 }] });
		expect((await products()).map(product => product.name)).toEqual(['Tomate grappe']);
	});
});

describe('shop article codes (SKU) per store', () => {
	const codes = () => sqlite.prepare('SELECT user_id AS userId, store_key AS store, code, product_id AS productId FROM shopping_store_item_codes ORDER BY code').all() as Array<{ userId: string; store: string; code: string; productId: string }>;

	it('keeps the code apart from the name and matches the next receipt of the same store by it', async () => {
		await createReceipt({ storeName: 'ARAVIE', items: [{ name: 'PAPIER PEINT INTISSE', price: 19.9, storeItemCode: 'MO88203' }] });
		const paper = await productId(session, 'PAPIER PEINT INTISSE');
		expect(codes()).toMatchObject([{ store: 'aravie', code: 'MO88203', productId: paper }]);
		// Another spelling of the name: the code of the same store decides.
		await createReceipt({ storeName: 'Aravie', items: [{ name: 'PAP PEINT INTIS BLANC', price: 21, storeItemCode: 'mo88203' }] });
		let { products } = await hub();
		expect(products.map((product: { name: string }) => product.name)).toEqual(['PAPIER PEINT INTISSE']);
		expect(products[0].storeCodes).toEqual([{ store: 'Aravie', code: 'MO88203' }]);
		expect(products[0].priceHistory).toHaveLength(2);
		// The same code in another store is another article.
		await createReceipt({ storeName: 'Castorama', items: [{ name: 'PEINTURE BLANCHE', price: 30, storeItemCode: 'MO88203' }] });
		({ products } = await hub());
		expect(products.map((product: { name: string }) => product.name).sort()).toEqual(['PAPIER PEINT INTISSE', 'PEINTURE BLANCHE']);
		expect(codes().map(row => row.store)).toEqual(['aravie', 'castorama']);
		// Never another user's code.
		await asBob({ storeName: 'ARAVIE', items: [{ name: 'COLLE', price: 5, storeItemCode: 'MO88203' }] });
		expect((await (await hubRoute.GET(event(bob, 'GET'))).json()).products.map((product: { name: string }) => product.name)).toEqual(['COLLE']);
	});

	it('refuses a code that is no shop article code and drops the codes with the product and the account', async () => {
		expect(await json(await createReceipt({ storeName: 'ARAVIE', items: [{ name: 'X', price: 1, storeItemCode: '3410532200668' }] }))).toMatchObject({ status: 400, field: 'storeItemCode' });
		expect(await json(await createReceipt({ storeName: 'ARAVIE', items: [{ name: 'X', price: 1, storeItemCode: '500ML' }] }))).toMatchObject({ status: 400, field: 'storeItemCode' });
		await createReceipt({ storeName: 'ARAVIE', items: [{ name: 'COLLE', price: 5, storeItemCode: 'MO88953' }] });
		await asBob({ storeName: 'ARAVIE', items: [{ name: 'GANTS', price: 3, storeItemCode: 'MOI57762' }] });
		const glue = await productId(session, 'COLLE');
		await hubRoute.DELETE(event(session, 'DELETE', { id: glue }));
		expect(codes().map(row => row.code)).toEqual(['MOI57762']);
		sqlite.prepare("DELETE FROM users WHERE username = 'bob'").run();
		expect(codes()).toEqual([]);
	});
});

describe('categories of catalog products', () => {
	type CategorizedProduct = { id: string; name: string; category: string | null; categorySource: string | null };
	const products = async (): Promise<CategorizedProduct[]> => (await hub()).products;
	const byName = async (name: string) => (await products()).find(product => product.name === name)!;
	const setCategory = async (who: string, productId: string, category: unknown) => json(await categoryRoute.PUT(event(who, 'PUT', { productId, category })));
	const review = async () => json(await reviewRoute.POST(event(session, 'POST', { action: 'run' })));

	it('detects the category of products saved from a receipt with the list rules', async () => {
		await createReceipt({ currency: 'PLN', items: ['Pszenica łuskana', 'Mak niebieski suchy', 'Cukier', 'Miód', 'Olej roślinny', 'Sól', 'Liść laurowy', 'Cynamon w laskach', 'Mleko']
			.map(name => ({ name, price: 3 })) });
		const list = await products();
		expect(Object.fromEntries(list.map(product => [product.name, [product.category, product.categorySource]]))).toEqual({
			'Pszenica łuskana': ['gewuerze', 'auto'], 'Mak niebieski suchy': ['gewuerze', 'auto'], Cukier: ['gewuerze', 'auto'], 'Miód': ['gewuerze', 'auto'],
			'Olej roślinny': ['gewuerze', 'auto'], 'Sól': ['gewuerze', 'auto'], 'Liść laurowy': ['gewuerze', 'auto'], 'Cynamon w laskach': ['gewuerze', 'auto'],
			Mleko: ['milch', 'auto']
		});
	});

	it('keeps a category the user chose through the catalog check and renames; null gives it back to the rules', async () => {
		await createReceipt({ currency: 'PLN', items: [{ name: 'Rodzynki', price: 5 }] });
		const raisins = await byName('Rodzynki');
		expect(await setCategory(session, raisins.id, 'snacks')).toMatchObject({ status: 200, category: 'snacks', categorySource: 'manual' });
		expect(await review()).toMatchObject({ status: 200, categorized: 0 });
		await namesRoute.PUT(event(session, 'PUT', { productId: raisins.id, locale: 'pl', name: 'Rodzynki sułtańskie' }));
		expect(await byName('Rodzynki sułtańskie')).toMatchObject({ category: 'snacks', categorySource: 'manual' });
		expect(await setCategory(session, raisins.id, null)).toMatchObject({ status: 200, category: 'gewuerze', categorySource: 'auto' });
		// Only existing categories, only the own catalog.
		expect(await setCategory(session, raisins.id, 'zboza')).toMatchObject({ status: 400 });
		expect(await setCategory(bob, raisins.id, 'snacks')).toMatchObject({ status: 404 });
	});

	it('gives new products the category of the receipt department, but a specific rule wins over a broad one', async () => {
		await createReceipt({ currency: 'EUR', items: [
			{ name: 'XYZQ TRAD', price: 9.09, section: 'fleisch' },
			{ name: 'OREO', price: 2.1, section: 'gewuerze', sectionBroad: true },
			{ name: 'QWERTY 6P', price: 3.5, section: 'haushalt' }
		] });
		const list = await products();
		expect(Object.fromEntries(list.map(product => [product.name, [product.category, product.categorySource]]))).toMatchObject({
			'XYZQ TRAD': ['fleisch', 'receipt'], OREO: ['snacks', 'auto'], 'QWERTY 6P': ['haushalt', 'receipt']
		});
		expect(await createReceipt({ currency: 'EUR', items: [{ name: 'X', price: 1, section: 'zboza' }] })).toMatchObject({ status: 400 });
	});

	it('asks instead of changing the category of an existing product, and changes it only on the answer', async () => {
		await createReceipt({ currency: 'PLN', items: [{ name: 'Rodzynki', price: 5 }] });
		const raisins = await byName('Rodzynki');
		await setCategory(session, raisins.id, 'snacks');
		const saved = await json(await createReceipt({ currency: 'PLN', items: [{ name: 'Rodzynki', price: 5, productId: raisins.id, section: 'obst' }] }));
		expect(saved.categoryConflicts).toEqual([{ line: 0, productId: raisins.id, productName: 'Rodzynki', current: 'snacks', proposed: 'obst' }]);
		expect(await byName('Rodzynki')).toMatchObject({ category: 'snacks', categorySource: 'manual' });
		// A broad department never asks.
		const broad = await json(await createReceipt({ currency: 'PLN', items: [{ name: 'Rodzynki', price: 5, productId: raisins.id, section: 'gewuerze', sectionBroad: true }] }));
		expect(broad.categoryConflicts).toBeUndefined();
		// "Change to the receipt category" stores it as the user's own choice.
		const changed = await json(await createReceipt({ currency: 'PLN', items: [{ name: 'Rodzynki', price: 5, productId: raisins.id, section: 'obst', useSection: true }] }));
		expect(changed.categoryConflicts).toBeUndefined();
		expect(await byName('Rodzynki')).toMatchObject({ category: 'obst', categorySource: 'manual' });
	});

	it('fills the categories of older products on the catalog check', async () => {
		await createReceipt({ currency: 'PLN', items: [{ name: 'Majeranek', price: 2 }, { name: 'Goździki', price: 2 }] });
		sqlite.exec('UPDATE shopping_products SET category = NULL, category_source = NULL');
		expect(await review()).toMatchObject({ status: 200, categorized: 2 });
		expect((await products()).map(product => product.category)).toEqual(['gewuerze', 'gewuerze']);
	});
});
