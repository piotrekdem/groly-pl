import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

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

import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { fillMissingNames, mergeSuggestions, rejectMergeSuggestion, reviewAllCatalogs } from './catalogReview';
import { linkCatalogProduct } from './shoppingCatalogLink';
import * as reviewRoute from '../../routes/api/shopping-hub/catalog-review/+server';
import * as mergeRoute from '../../routes/api/shopping-hub/merge/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';

let alice: { id: string; session: string };
let bob: { id: string; session: string };
let seq = 0;

function event(session: string, method: string, body?: unknown) {
	const url = new URL('/api/shopping-hub/catalog-review', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
const product = (userId: string, name: string, nameLocale: string | null = 'fr') => {
	const id = `p${++seq}`;
	db.insert(shoppingProducts).values({ id, userId, name, nameLocale: nameLocale as 'fr', brand: null, barcode: null, unit: null, createdAt: 1, updatedAt: 1 }).run();
	return id;
};
const names = (id: string) => (sqlite.prepare('SELECT locale, name, source FROM shopping_product_names WHERE product_id = ? ORDER BY locale').all(id) as Array<{ locale: string; name: string; source: string }>);
const account = async (name: string) => { const id = await createUser(name, 'Password123'); return { id, session: (await login(name, 'Password123'))!.sessionId }; };

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
});

describe('shared catalog match for receipts and the shopping list', () => {
	it('finds the product a receipt line created when the same thing is put on the list, and the other way round', async () => {
		await receiptsRoute.POST(event(alice.session, 'POST', { storeName: 'Leclerc', purchasedAt: Date.UTC(2026, 11, 19), language: 'fr', items: [{ name: 'TOMATE GRAPPE', price: 2.99 }] }));
		const tomato = db.select().from(shoppingProducts).all().find(row => row.name === 'Tomates')!;
		// A list entry in Polish: the dictionary name of the same product links it at once.
		expect(linkCatalogProduct(alice.id, { name: 'Pomidory', locale: 'pl', decision: 'auto' })).toMatchObject({ state: 'linked', product: { id: tomato.id } });
		// A list name with a size goes through the same cleaned-name step: offered, not linked unasked.
		expect(linkCatalogProduct(alice.id, { name: 'TOMATE GRAPPE 500G', locale: 'fr', decision: 'auto' })).toMatchObject({ state: 'similar', candidates: [{ id: tomato.id }] });
		// A product made from the list is found by the next receipt line through the dictionary.
		const created = linkCatalogProduct(alice.id, { name: 'Pieczarki', locale: 'pl', decision: 'auto' });
		expect(created).toMatchObject({ state: 'created' });
		await receiptsRoute.POST(event(alice.session, 'POST', { storeName: 'Leclerc', purchasedAt: Date.UTC(2026, 11, 19), language: 'fr', items: [{ name: 'CHAMPIGNON DE PARIS', price: 1.89 }] }));
		const rows = db.select().from(shoppingProducts).all().filter(row => row.userId === alice.id);
		expect(rows.map(row => row.name).sort()).toEqual(['Pieczarki', 'Tomates']);
		// The printed name stays as a receipt name; the name typed on the list stays as typed.
		expect(names((created as { product: { id: string } }).product.id).find(row => row.source === 'receipt')).toMatchObject({ locale: 'fr', name: 'CHAMPIGNON DE PARIS' });
	});
});

describe('local catalog check', () => {
	it('fills missing names only when the cleaned name translates as a whole, without touching other names', () => {
		const yogurt = product(alice.id, 'YAOURT NATURE 4X125G');
		const chocolate = product(alice.id, 'CHOCOLAT AU LAIT');
		const milk = product(alice.id, 'Lait');
		db.insert(shoppingProductNames).values({ id: 'n1', userId: alice.id, productId: milk, locale: 'pl', name: 'Mleko UHT', normalizedName: 'mleko uht', source: 'manual', dictionaryVersion: 2, createdAt: 1, updatedAt: 1 }).run();
		const written = fillMissingNames(db, alice.id, 5);
		expect(names(yogurt).map(row => [row.locale, row.name, row.source])).toEqual([['de', 'Naturjoghurt', 'auto'], ['en', 'Plain yogurt', 'auto'], ['pl', 'Jogurt naturalny', 'auto']]);
		// "au lait" is not every word known as one product: nothing is guessed.
		expect(names(chocolate)).toEqual([]);
		// A manual name stays; only the free languages are filled.
		expect(names(milk).map(row => [row.locale, row.name, row.source])).toEqual([['de', 'Milch', 'auto'], ['en', 'Milk', 'auto'], ['pl', 'Mleko UHT', 'manual']]);
		expect(written).toBe(5);
		// Nothing more to do on the next run; other users' products are filled by the background run only for them.
		expect(fillMissingNames(db, alice.id)).toBe(0);
		const bobs = product(bob.id, 'Lait');
		// Bob's three names, and the categories the rules recognise (none was chosen by hand).
		expect(reviewAllCatalogs(db)).toBe(7);
		expect(reviewAllCatalogs(db)).toBe(0);
		const categories = sqlite.prepare('SELECT name, category, category_source AS source FROM shopping_products ORDER BY name, user_id').all();
		expect(categories).toEqual([
			{ name: 'CHOCOLAT AU LAIT', category: 'snacks', source: 'auto' },
			{ name: 'Lait', category: 'milch', source: 'auto' }, { name: 'Lait', category: 'milch', source: 'auto' },
			{ name: 'YAOURT NATURE 4X125G', category: 'milch', source: 'auto' }
		]);
		expect(names(bobs)).toHaveLength(3);
	});

	it('does not fill a name another product already carries', () => {
		product(alice.id, 'Milk', 'en');
		const lait = product(alice.id, 'Lait');
		fillMissingNames(db, alice.id);
		expect(names(lait).map(row => row.locale)).toEqual(['de', 'pl']);
	});

	it('suggests merging products that look like one, never variants; other sizes only as medium', () => {
		const tomatoes = product(alice.id, 'Pomidory', 'pl');
		const grappe = product(alice.id, 'TOMATE GRAPPE');
		product(alice.id, 'TOMATES CERISES');
		const pepper = product(alice.id, 'POIVRON TRICOLORE FLOWPACK');
		const pepper2 = product(alice.id, 'Poivron tricolore');
		product(alice.id, 'Jogurt truskawkowy', 'pl');
		product(alice.id, 'Jogurt waniliowy', 'pl');
		product(alice.id, 'LAIT 1L');
		product(alice.id, 'LAIT 500ML');
		product(bob.id, 'Pomidory', 'pl');
		const suggestions = mergeSuggestions(db, alice.id);
		expect(suggestions.map(pair => [pair.a.name, pair.b.name, pair.reason, pair.confidence])).toEqual([
			['POIVRON TRICOLORE FLOWPACK', 'Poivron tricolore', 'same_name', 'high'],
			['Pomidory', 'TOMATE GRAPPE', 'dictionary', 'high'],
			['LAIT 1L', 'LAIT 500ML', 'other_size', 'medium']
		]);
		// Cherry tomatoes are a kind of their own.
		expect(new Set(suggestions.slice(0, 2).flatMap(pair => [pair.a.id, pair.b.id]))).toEqual(new Set([pepper, pepper2, tomatoes, grappe]));
	});

	it('finds sure pairs by stem, receipt alias and shop code, medium ones by shared words, and blocks variants and unrelated products', () => {
		const pairs = () => mergeSuggestions(db, alice.id).map(pair => [pair.a.name, pair.b.name, pair.reason, pair.confidence]);
		product(alice.id, 'Masło', 'pl');
		product(alice.id, 'Masło słone', 'pl');
		product(alice.id, 'Chleb', 'pl');
		product(alice.id, 'Beurre doux', 'fr');
		product(alice.id, 'Mleko bez laktozy', 'pl');
		product(alice.id, 'Mleko', 'pl');
		// Unrelated products and variants are never suggested.
		expect(pairs()).toEqual([]);
		sqlite.exec('DELETE FROM shopping_products');
		// The same stems without accents, pack noise and plural endings.
		product(alice.id, 'CAROTTES FORMAT FAMILIAL');
		product(alice.id, 'Carotte');
		// A receipt alias of one product is the name of the other.
		const spread = product(alice.id, 'Pasta do kanapek', 'pl');
		product(alice.id, 'TARTINADE PAV20');
		db.insert(shoppingProductNames).values({ id: 'n1', userId: alice.id, productId: spread, locale: 'fr', name: 'TARTINADE', normalizedName: 'tartinade', source: 'receipt', createdAt: 1, updatedAt: 1 }).run();
		// One shop article code on both (other stores).
		const mais = product(alice.id, 'GALETTE BRETONNE');
		const mais2 = product(alice.id, 'Ciastka maślane', 'pl');
		sqlite.prepare('INSERT INTO shopping_store_item_codes (user_id, store_key, code, product_id, updated_at) VALUES (?, ?, ?, ?, 1), (?, ?, ?, ?, 1)').run(alice.id, 'E LECLERC', '0134929', mais, alice.id, 'LECLERC', '0134929', mais2);
		// Medium: a shared word and an abbreviation of the till.
		product(alice.id, 'CONC TOMATES');
		product(alice.id, 'Concentré de tomates');
		expect(pairs()).toEqual([
			['CAROTTES FORMAT FAMILIAL', 'Carotte', 'dictionary', 'high'],
			['Pasta do kanapek', 'TARTINADE PAV20', 'receipt_alias', 'high'],
			['GALETTE BRETONNE', 'Ciastka maślane', 'store_code', 'high'],
			['CONC TOMATES', 'Concentré de tomates', 'similar_words', 'medium']
		]);
	});

	it('merges only the sure pairs at once, into the longer price history, and skips chains', async () => {
		const carrot = product(alice.id, 'Carotte');
		const carrots = product(alice.id, 'CAROTTES FORMAT FAMILIAL');
		product(alice.id, 'CAROTTES FLOWPACK');
		product(alice.id, 'LAIT 1L');
		product(alice.id, 'LAIT 500ML');
		sqlite.prepare('UPDATE shopping_products SET category = ?, category_source = ? WHERE id = ?').run('snacks', 'manual', carrot);
		for (const [i, id] of [carrots, carrots].entries()) sqlite.prepare('INSERT INTO shopping_price_observations (id, user_id, product_id, price, currency, purchased_at, created_at) VALUES (?, ?, ?, 1, ?, 1, 1)').run(`o${i}`, alice.id, id, 'EUR');
		const answer = await (await reviewRoute.POST(event(alice.session, 'POST', { action: 'merge_high' }))).json();
		// Three sure pairs among the carrots: two merges, the third pair is a chain of a merged product.
		expect(answer).toMatchObject({ ok: true, merged: 2, skipped: 1 });
		const left = sqlite.prepare('SELECT id, name, category, category_source AS source FROM shopping_products WHERE user_id = ? ORDER BY name').all(alice.id);
		expect(left).toEqual([
			{ id: carrots, name: 'CAROTTES FORMAT FAMILIAL', category: 'snacks', source: 'manual' },
			expect.objectContaining({ name: 'LAIT 1L' }), expect.objectContaining({ name: 'LAIT 500ML' })
		]);
		// The medium pair is still only suggested.
		expect(answer.suggestions.map((pair: { confidence: string }) => pair.confidence)).toEqual(['medium']);
	});

	it('merges the selected products into the chosen target, all or nothing', async () => {
		const a = product(alice.id, 'Pomme');
		const b = product(alice.id, 'Jabłko', 'pl');
		const c = product(alice.id, 'Apple', 'en');
		const other = product(bob.id, 'Apfel', 'de');
		expect((await mergeRoute.POST(event(alice.session, 'POST', { sourceIds: [a, other], targetId: c }))).status).toBe(404);
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_products WHERE user_id = ?').get(alice.id)).toEqual({ n: 3 });
		expect((await mergeRoute.POST(event(alice.session, 'POST', { sourceIds: [a, c], targetId: c }))).status).toBe(400);
		const merged = await mergeRoute.POST(event(alice.session, 'POST', { sourceIds: [a, b], targetId: c }));
		expect(await merged.json()).toMatchObject({ ok: true, id: c, merged: 2 });
		expect(sqlite.prepare('SELECT id FROM shopping_products WHERE user_id = ?').all(alice.id)).toEqual([{ id: c }]);
	});

	it('remembers a rejected pair and drops a merged one', async () => {
		const a = product(alice.id, 'POIVRON TRICOLORE FLOWPACK');
		const b = product(alice.id, 'Poivron tricolore');
		const c = product(alice.id, 'Pomidory', 'pl');
		const d = product(alice.id, 'TOMATE GRAPPE');
		expect((await (await reviewRoute.GET(event(alice.session, 'GET'))).json()).suggestions).toHaveLength(2);
		const rejected = await (await reviewRoute.POST(event(alice.session, 'POST', { action: 'reject', productIds: [b, a] }))).json();
		expect(rejected.suggestions.map((pair: { a: { id: string } }) => pair.a.id)).toEqual([c]);
		expect(mergeSuggestions(db, alice.id)).toHaveLength(1);
		// Not for another user's products.
		expect((await reviewRoute.POST(event(bob.session, 'POST', { action: 'reject', productIds: [c, d] }))).status).toBe(404);
		expect(rejectMergeSuggestion(db, bob.id, c, d)).toBe(false);
		// "Merge" uses the existing merge: the pair is gone afterwards.
		const merged = await mergeRoute.POST(event(alice.session, 'POST', { sourceId: d, targetId: c }));
		expect(merged.status).toBe(200);
		expect(mergeSuggestions(db, alice.id)).toEqual([]);
		// Deleting a product drops its rejected pairs too.
		sqlite.prepare('DELETE FROM shopping_products WHERE id = ?').run(a);
		expect(sqlite.prepare('SELECT COUNT(*) AS n FROM shopping_product_merge_rejections').get()).toEqual({ n: 0 });
	});

	it('runs the check on request and answers the suggestions', async () => {
		product(alice.id, 'YAOURT NATURE 4X125G');
		const answer = await (await reviewRoute.POST(event(alice.session, 'POST', { action: 'run' }))).json();
		expect(answer).toMatchObject({ ok: true, filled: 3, suggestions: [] });
		expect((await reviewRoute.POST(event(alice.session, 'POST', { action: 'nope' }))).status).toBe(400);
	});

	it('shows the bulk buttons: "Scal wszystkie pewne" with a confirmation, select mode with checkboxes and "Scal wybrane (N)" from two products', async () => {
		product(alice.id, 'Carotte');
		product(alice.id, 'CAROTTES FLOWPACK');
		expect(await (await reviewRoute.GET(event(alice.session, 'GET'))).json()).toMatchObject({ sure: 1 });
		const page = readFileSync('src/routes/zakupy-ceny/+page.svelte', 'utf8');
		expect(page).toContain("onclick={() => reviewCatalog({ action: 'merge_high' })}");
		expect(page).toContain('{shoppingMergeAllSureConfirm(sureCount)}');
		expect(page).toContain('data-testid="merge-select-checkbox"');
		expect(page).toContain('{#if selectMode && selectedProducts.length >= 2}');
		expect(page).toContain('id="merge-selected-target"');
		const pl = JSON.parse(readFileSync('messages/pl.json', 'utf8'));
		expect([pl.shopping_merge_all_sure, pl.shopping_merge_select_mode, pl.shopping_merge_selected]).toEqual(['Scal wszystkie pewne ({count})', 'Zaznacz do scalenia', 'Scal wybrane ({count})']);
	});
});
