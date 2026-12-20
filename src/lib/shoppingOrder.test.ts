import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
	CATALOG_ORDERS, SESSION_GAP_MS, SHOPPING_LIST_ORDERS, collatorFor, emptyRoute, learnedPositions, readCatalogOrder, readRoute, readShoppingListOrder,
	recordCheck, routeKey, saveCatalogOrder, saveRoute, saveShoppingListOrder, settleRoute, sortCatalog, sortShoppingList, undoCheck, type RouteState
} from './shoppingOrder';

const messages = (lang: string) => JSON.parse(readFileSync(`messages/${lang}.json`, 'utf8')) as Record<string, string>;
type Product = { name: string; category: string | null };
const access = { name: (item: Product) => item.name, category: (item: Product) => item.category };
const names = (items: Product[]) => items.map(item => item.name);
const memory = () => {
	const values = new Map<string, string>();
	return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
};

const PRODUCTS: Product[] = [
	{ name: 'Śliwki', category: 'obst' }, { name: 'Jabłka', category: 'obst' }, { name: 'Ser żółty', category: 'milch' },
	{ name: 'Masło', category: 'milch' }, { name: 'Zapałki', category: null }, { name: 'Chleb', category: 'backwaren' }, { name: 'Ćwikła', category: 'default' }
];

describe('catalog order', () => {
	it('offers By category and Alphabetically next to the unchanged period filter', () => {
		expect(CATALOG_ORDERS).toEqual(['category', 'alpha']);
		expect([messages('pl').shopping_order_category, messages('pl').shopping_order_alpha]).toEqual(['Według kategorii', 'Alfabetycznie']);
		const page = readFileSync('src/routes/zakupy-ceny/+page.svelte', 'utf8');
		const header = page.slice(page.indexOf('aria-label={t.shopping_hub_product_date_range}'), page.indexOf('class="hub-product-list"'));
		expect([...header.matchAll(/<option value="(\w+)">\{t\.(\w+)\}/gu)].map(match => [match[1], messages('pl')[match[2]]])).toEqual([
			['all', 'Wszystkie'], ['7', '7 dni'], ['30', '30 dni'], ['90', '3 miesiące'], ['180', '6 miesięcy'], ['365', 'Rok']
		]);
		expect(header).toContain('data-testid="catalog-order"');
	});

	it('groups by the translated category name, A–Z inside, products without a category last', () => {
		const tail = ['Ćwikła', 'Zapałki'];
		// pl: Nabiał i sery, Owoce i warzywa, Pieczywo i wypieki.
		expect(names(sortCatalog(PRODUCTS, 'category', 'pl', access))).toEqual(['Masło', 'Ser żółty', 'Jabłka', 'Śliwki', 'Chleb', ...tail]);
		// fr: Boulangerie, Fruits et légumes, Produits laitiers.
		expect(names(sortCatalog(PRODUCTS, 'category', 'fr', access))).toEqual(['Chleb', 'Jabłka', 'Śliwki', 'Masło', 'Ser żółty', ...tail]);
		// en: Bakery, Dairy, Fruit & Veg.
		expect(names(sortCatalog(PRODUCTS, 'category', 'en', access))).toEqual(['Chleb', 'Masło', 'Ser żółty', 'Jabłka', 'Śliwki', ...tail]);
		// de: Backwaren, Milch & Käse, Obst & Gemüse.
		expect(names(sortCatalog(PRODUCTS, 'category', 'de', access))).toEqual(['Chleb', 'Masło', 'Ser żółty', 'Jabłka', 'Śliwki', ...tail]);
	});

	it('sorts A–Z with the collator of the interface language', () => {
		expect(names(sortCatalog(PRODUCTS, 'alpha', 'pl', access))).toEqual(['Chleb', 'Ćwikła', 'Jabłka', 'Masło', 'Ser żółty', 'Śliwki', 'Zapałki']);
		const words = ['Zebra', 'Äpfel', 'Öl', 'Apfel', 'éclair', 'Eis', 'Œuf', 'Ost', 'Łosoś', 'Lody'];
		for (const lang of ['pl', 'fr', 'en', 'de']) {
			const collator = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
			expect(sortCatalog(words.map(name => ({ name, category: null })), 'alpha', lang, access).map(item => item.name)).toEqual([...words].sort(collator.compare));
		}
		// Polish puts Ł after L, German keeps Ä with A.
		expect(['Łosoś', 'Lody', 'Mak'].sort(collatorFor('pl').compare)).toEqual(['Lody', 'Łosoś', 'Mak']);
		expect(['Zebra', 'Äpfel', 'Birne'].sort(collatorFor('de').compare)).toEqual(['Äpfel', 'Birne', 'Zebra']);
		expect(collatorFor('fr').compare('numéro 10', 'numéro 9')).toBeGreaterThan(0);
	});
});

describe('shopping list order', () => {
	it('has three orders with labels in all four languages', () => {
		expect(SHOPPING_LIST_ORDERS).toEqual(['category', 'alpha', 'route']);
		expect(['category', 'alpha', 'route'].map(order => messages('pl')[`shopping_order_${order}`])).toEqual(['Według kategorii', 'Alfabetycznie', 'Według kolejności odhaczania']);
		for (const lang of ['fr', 'en', 'de']) for (const order of SHOPPING_LIST_ORDERS) expect(messages(lang)[`shopping_order_${order}`]).toBeTruthy();
		const page = readFileSync('src/routes/listen/[id]/+page.svelte', 'utf8');
		expect(page).toContain('data-testid="list-order"');
		// Every check and uncheck of a shopping list teaches the route; the checked drawer uses the same order.
		expect(page).toContain('if (!isChecklist) learnCheck(item, isChecked);');
		expect(page).toContain('return orderItems(userSettings.showAllCheckedItems ? sorted : sorted.slice(0, 16));');
	});

	type Line = { name: string; category: string };
	const LIST: Line[] = [
		{ name: 'Mleko', category: 'milch' }, { name: 'Chleb', category: 'backwaren' }, { name: 'Banany', category: 'obst' },
		{ name: 'Jogurt', category: 'milch' }, { name: 'Płyn do naczyń', category: 'haushalt' }, { name: 'Ziemniaki', category: 'obst' }
	];
	const lineAccess = { name: (line: Line) => line.name, category: (line: Line) => line.category, key: (line: Line) => routeKey(line) };
	const HOUR = 60 * 60 * 1000;
	const shop = (state: RouteState, start: number, order: string[]) =>
		order.reduce((current, name, index) => recordCheck(current, routeKey({ name }), start + index * 60_000), state);

	it('sorts by category and alphabetically like the catalog', () => {
		expect(sortShoppingList(LIST, 'category', 'pl', lineAccess).map(line => line.name)).toEqual(['Płyn do naczyń', 'Jogurt', 'Mleko', 'Banany', 'Ziemniaki', 'Chleb']);
		expect(sortShoppingList(LIST, 'alpha', 'pl', lineAccess).map(line => line.name)).toEqual(['Banany', 'Chleb', 'Jogurt', 'Mleko', 'Płyn do naczyń', 'Ziemniaki']);
	});

	it('learns the relative position of every item from several shopping sessions', () => {
		const day = Date.UTC(2026, 11, 1, 10);
		let state = shop(emptyRoute(), day, ['Banany', 'Ziemniaki', 'Chleb', 'Mleko']);
		// The open session already counts: positions index / (count - 1).
		expect(learnedPositions(state, day + HOUR)).toEqual({
			'name:banany': { avg: 0, n: 1 }, 'name:ziemniaki': { avg: 1 / 3, n: 1 }, 'name:chleb': { avg: 2 / 3, n: 1 }, 'name:mleko': { avg: 1, n: 1 }
		});
		// Checks within two hours are one session; a longer gap starts the next one.
		state = shop(state, day + 1 * 86400000, ['Banany', 'Chleb', 'Mleko']);
		expect(state.session.map(check => check.key)).toEqual(['name:banany', 'name:chleb', 'name:mleko']);
		const positions = learnedPositions(state, day + 2 * 86400000);
		expect(positions['name:chleb'].avg).toBeCloseTo((2 / 3 + 1 / 2) / 2, 10);
		expect(positions['name:chleb'].n).toBe(2);
		expect(positions['name:banany']).toEqual({ avg: 0, n: 2 });
		expect(positions['name:mleko']).toEqual({ avg: 1, n: 2 });
		expect(positions['name:ziemniaki']).toEqual({ avg: 1 / 3, n: 1 });
		// Never checked items come last, A–Z.
		expect(sortShoppingList(LIST, 'route', 'pl', lineAccess, positions).map(line => line.name)).toEqual(['Banany', 'Ziemniaki', 'Chleb', 'Mleko', 'Jogurt', 'Płyn do naczyń']);
		// A session with one check teaches nothing.
		const single = settleRoute(recordCheck(emptyRoute(), 'name:sol', day), day + SESSION_GAP_MS + 1);
		expect(single).toEqual(emptyRoute());
	});

	it('takes an unchecked item back out of the current session', () => {
		const day = Date.UTC(2026, 11, 5, 10);
		let state = shop(emptyRoute(), day, ['Banany', 'Mleko', 'Chleb']);
		state = undoCheck(state, routeKey({ name: 'Mleko' }), day + 5 * 60_000);
		expect(state.session.map(check => check.key)).toEqual(['name:banany', 'name:chleb']);
		expect(learnedPositions(state, day + HOUR)).toEqual({ 'name:banany': { avg: 0, n: 1 }, 'name:chleb': { avg: 1, n: 1 } });
		// Checked twice in one session counts once, at the first place.
		expect(recordCheck(state, 'name:banany', day + 6 * 60_000).session).toHaveLength(2);
		// The product id wins over the name when the item has one.
		expect(routeKey({ productId: 'p1', name: 'Mleko' })).toBe('id:p1');
		expect(routeKey({ name: '  MLEKO  ' })).toBe(routeKey({ name: 'mleko' }));
	});

	it('keeps the catalog choice, the list choice and the learned route apart in localStorage', () => {
		const store = memory();
		expect([readCatalogOrder('u1', store), readShoppingListOrder('u1', store)]).toEqual(['category', 'category']);
		saveCatalogOrder('alpha', 'u1', store);
		saveShoppingListOrder('route', 'u1', store);
		expect([readCatalogOrder('u1', store), readShoppingListOrder('u1', store)]).toEqual(['alpha', 'route']);
		expect([...store.values.keys()].sort()).toEqual(['groly_catalog_order:u1', 'groly_shopping_list_order:u1']);
		saveShoppingListOrder('alpha', 'u1', store);
		expect(readCatalogOrder('u1', store)).toBe('alpha');
		const state = shop(emptyRoute(), 0, ['Banany', 'Mleko']);
		saveRoute(state, 'u1', store);
		expect(readRoute('u1', store)).toEqual(state);
		expect(readRoute('u2', store)).toEqual(emptyRoute());
		// Unknown or broken values fall back quietly.
		store.setItem('groly_shopping_list_order:u1', 'za');
		store.setItem('groly_shopping_route:u1', '{oops');
		expect([readShoppingListOrder('u1', store), readRoute('u1', store)]).toEqual(['category', emptyRoute()]);
	});
});
