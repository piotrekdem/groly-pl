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
vi.mock('#lib/server/pushDebounce', () => ({ schedulePushForItemAdded: vi.fn() }));

import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { items, listMembers, lists, mealPlanEntries, recipeIngredientExclusions, recipeIngredients, recipes } from '#lib/db/schema';
import { sumPlannedIngredients, type PlannedIngredient } from './mealPlanShopping';
import * as previewRoute from '../../routes/api/meal-plan/shopping/preview/+server';
import * as addRoute from '../../routes/api/meal-plan/shopping/+server';
import type { PlanShoppingPreview } from '#lib/mealPlanShoppingTypes';

function event(session: string, path: string, body: unknown) {
	const url = new URL(path, 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
const preview = async (session: string, body: unknown) => {
	const response = await previewRoute.POST(event(session, '/api/meal-plan/shopping/preview', body));
	return { status: response.status, body: await response.json() as PlanShoppingPreview & { error?: string } };
};
const add = async (session: string, body: unknown) => {
	const response = await addRoute.POST(event(session, '/api/meal-plan/shopping', body));
	return { status: response.status, body: await response.json() };
};

const ingredient = (name: string, amount: number | null, unit: string | null, recipeTitle = 'A', excluded = false): PlannedIngredient =>
	({ ingredientId: name, entryId: recipeTitle, recipeTitle, name, amount, unit, excluded });

describe('summing planned ingredients', () => {
	it('adds masses in g/kg, volumes in ml/l and pieces, keeping other units apart', () => {
		const lines = sumPlannedIngredients([
			ingredient('Mąka', 500, 'g', 'Placki'),
			ingredient('mąki', 0.75, 'kg', 'Chleb'),
			ingredient('Mleko', 250, 'ml'),
			ingredient('mleko', 1, 'l'),
			ingredient('Jajka', 2, 'szt.'),
			ingredient('jajka', 3, null),
			ingredient('Oliwa', 2, 'łyżki'),
			ingredient('Oliwa', 1, 'łyżki'),
			ingredient('Oliwa', 100, 'ml'),
			ingredient('Sól', null, null)
		]);
		const byName = (name: string, unit?: string | null) => lines.find(line => line.name === name && (unit === undefined || line.unit === unit));
		expect(byName('Mąka')).toMatchObject({ amount: 1.25, unit: 'kg', quantityInfo: '1,25 kg', recipes: ['Placki', 'Chleb'], status: 'add' });
		expect(byName('Mleko')).toMatchObject({ amount: 1.25, unit: 'l', quantityInfo: '1,25 l' });
		expect(byName('Jajka')).toMatchObject({ amount: 5, unit: null, quantityInfo: '5' });
		expect(byName('Oliwa', 'łyżki')).toMatchObject({ amount: 3, quantityInfo: '3 łyżki' });
		expect(byName('Oliwa', 'ml')).toMatchObject({ amount: 100, quantityInfo: '100 ml' });
		expect(byName('Sól')).toMatchObject({ amount: null, quantityInfo: null });
		expect(lines).toHaveLength(6);
	});

	it('keeps excluded ingredients apart and writes English decimals with a dot', () => {
		const lines = sumPlannedIngredients([ingredient('Sugar', 1.5, 'kg'), ingredient('Sugar', 100, 'g', 'B', true)], 'en');
		expect(lines).toEqual([
			expect.objectContaining({ name: 'Sugar', quantityInfo: '1.5 kg', status: 'add' }),
			expect.objectContaining({ name: 'Sugar', quantityInfo: '100 g', status: 'excluded' })
		]);
	});
});

describe('meal plan to shopping list', () => {
	let alice: { id: string; session: string };
	let bob: { id: string; session: string };
	beforeEach(async () => {
		sqlite.exec('DELETE FROM users');
		const account = async (name: string) => {
			const id = await createUser(name, 'Password123');
			return { id, session: (await login(name, 'Password123'))!.sessionId };
		};
		alice = await account('alice');
		bob = await account('bob');
		const ts = Date.now();
		db.insert(recipes).values([
			{ id: 'pancakes', userId: alice.id, title: 'Naleśniki', servings: 4, createdAt: ts, updatedAt: ts },
			{ id: 'bread', userId: alice.id, title: 'Chleb', servings: 1, createdAt: ts, updatedAt: ts },
			{ id: 'bob-cake', userId: bob.id, title: 'Ciasto Boba', servings: 2, createdAt: ts, updatedAt: ts }
		]).run();
		db.insert(recipeIngredients).values([
			{ id: 'p-flour', recipeId: 'pancakes', amount: '400', unit: 'g', name: 'mąka pszenna', sortOrder: 0 },
			{ id: 'p-milk', recipeId: 'pancakes', amount: '1/2', unit: 'l', name: 'mleko', sortOrder: 1 },
			{ id: 'p-eggs', recipeId: 'pancakes', amount: '2', unit: null, name: 'jajka', sortOrder: 2 },
			{ id: 'p-sugar', recipeId: 'pancakes', amount: '1', unit: 'łyżka', name: 'cukier', sortOrder: 3 },
			{ id: 'b-flour', recipeId: 'bread', amount: '0,5', unit: 'kg', name: 'Mąka pszenna', sortOrder: 0 },
			{ id: 'b-yeast', recipeId: 'bread', amount: '7', unit: 'g', name: 'drożdże', sortOrder: 1 },
			{ id: 'bob-secret', recipeId: 'bob-cake', amount: '1', unit: 'kg', name: 'sekretny składnik', sortOrder: 0 }
		]).run();
		db.insert(recipeIngredientExclusions).values({ userId: alice.id, ingredientId: 'p-sugar' }).run();
		db.insert(mealPlanEntries).values([
			{ id: 'mon', userId: alice.id, date: '2026-12-21', recipeId: 'pancakes', servings: 2, createdAt: 1, updatedAt: 1 },
			{ id: 'tue', userId: alice.id, date: '2026-12-22', recipeId: 'bread', servings: null, createdAt: 2, updatedAt: 2 },
			{ id: 'wed', userId: alice.id, date: '2026-12-23', recipeId: null, note: 'Pizza', createdAt: 3, updatedAt: 3 },
			{ id: 'bob-mon', userId: bob.id, date: '2026-12-21', recipeId: 'bob-cake', servings: 2, createdAt: 4, updatedAt: 4 }
		]).run();
		db.insert(lists).values([
			{ id: 'alice-list', ownerId: alice.id, name: 'Zakupy', createdAt: ts, updatedAt: ts },
			{ id: 'bob-list', ownerId: bob.id, name: 'Bob', createdAt: ts, updatedAt: ts },
			{ id: 'bob-shared', ownerId: bob.id, name: 'Wspólna', createdAt: ts, updatedAt: ts },
			{ id: 'bob-readonly', ownerId: bob.id, name: 'Tylko odczyt', createdAt: ts, updatedAt: ts }
		]).run();
		db.insert(listMembers).values([
			{ listId: 'bob-shared', userId: alice.id, permission: 'write', status: 'accepted' },
			{ listId: 'bob-readonly', userId: alice.id, permission: 'read', status: 'accepted' }
		]).run();
		db.insert(items).values({ id: 'eggs-on-list', listId: 'alice-list', name: 'Jajka', isChecked: false, createdAt: ts, updatedAt: ts }).run();
	});

	const dates = ['2026-12-21', '2026-12-22', '2026-12-23'];

	it('previews the chosen days scaled to the planned servings, summed per product', async () => {
		const { status, body } = await preview(alice.session, { dates, listId: 'alice-list', lang: 'pl' });
		expect(status).toBe(200);
		expect(body.days.map(day => day.entries.map(entry => [entry.title, entry.servings]))).toEqual([[['Naleśniki', 2]], [['Chleb', 1]], [['Pizza', 0]]]);
		const line = (name: string) => body.lines.find(entry => entry.name.toLowerCase() === name);
		// 400 g for 4 servings -> 200 g for 2, plus 0,5 kg of bread flour.
		expect(line('mąka pszenna')).toMatchObject({ quantityInfo: '700 g', recipes: ['Naleśniki', 'Chleb'], status: 'add' });
		expect(line('mleko')).toMatchObject({ quantityInfo: '250 ml', status: 'add' });
		expect(line('jajka')).toMatchObject({ quantityInfo: '1', status: 'on_list' });
		expect(line('cukier')).toMatchObject({ status: 'excluded' });
		expect(line('pizza')).toMatchObject({ status: 'note' });
		expect(JSON.stringify(body)).not.toContain('sekretny');
		expect(await (await preview(alice.session, { dates, listId: 'alice-list' })).body.lines.length).toBe(body.lines.length);
	});

	it('uses servings changed for this list only and leaves the plan alone', async () => {
		const { body } = await preview(alice.session, { dates: ['2026-12-21'], servings: { mon: 8 } });
		expect(body.lines.find(line => line.name === 'mąka pszenna')).toMatchObject({ quantityInfo: '800 g' });
		expect(body.lines.find(line => line.name === 'mleko')).toMatchObject({ quantityInfo: '1 l' });
		expect(sqlite.prepare("SELECT servings FROM meal_plan_entries WHERE id = 'mon'").get()).toEqual({ servings: 2 });
	});

	it('adds only the chosen lines, computed again on the server', async () => {
		const { body } = await preview(alice.session, { dates, listId: 'alice-list' });
		const keys = body.lines.filter(line => line.status === 'add').map(line => line.key);
		const result = await add(alice.session, { dates, listId: 'alice-list', keys: [...keys, 'p:forged|g'] });
		expect(result).toEqual({ status: 200, body: { added: keys.length, listId: 'alice-list' } });
		const names = (sqlite.prepare("SELECT name, quantity_info AS q FROM items WHERE list_id = 'alice-list' ORDER BY name").all() as Array<{ name: string; q: string | null }>);
		expect(names).toContainEqual({ name: 'mąka pszenna', q: '700 g' });
		expect(names).toContainEqual({ name: 'drożdże', q: '7 g' });
		expect(names.filter(row => row.name.toLowerCase() === 'jajka')).toHaveLength(1);
		expect(names.map(row => row.name)).not.toContain('cukier');
		expect(names.map(row => row.name)).not.toContain('Pizza');
	});

	it('writes to a shared list with write access only and never to foreign lists', async () => {
		expect((await preview(alice.session, { dates, listId: 'bob-list' })).status).toBe(403);
		expect((await add(alice.session, { dates, listId: 'bob-list', keys: [] })).status).toBe(403);
		expect((await add(alice.session, { dates, listId: 'bob-readonly', keys: [] })).status).toBe(403);
		expect((await add(alice.session, { dates, listId: 'missing', keys: [] })).status).toBe(404);
		const { body } = await preview(alice.session, { dates, listId: 'bob-shared' });
		const keys = body.lines.filter(line => line.status === 'add').map(line => line.key);
		expect((await add(alice.session, { dates, listId: 'bob-shared', keys })).body.added).toBe(keys.length);
		// Bob's own plan for the same day never reaches Alice's preview, and the other way round.
		const bobView = await preview(bob.session, { dates: ['2026-12-21'] });
		expect(bobView.body.lines.map(line => line.name)).toEqual(['sekretny składnik']);
	});

	it('refuses wrong dates, servings and keys', async () => {
		expect((await preview(alice.session, { dates: [] })).body.error).toBe('invalid_dates');
		expect((await preview(alice.session, { dates: ['21.12.2026'] })).body.error).toBe('invalid_dates');
		expect((await preview(alice.session, { dates: Array.from({ length: 32 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`) })).status).toBe(400);
		expect((await preview(alice.session, { dates, servings: { mon: 0 } })).body.error).toBe('invalid_servings');
		expect((await preview(alice.session, { dates, servings: { mon: 51 } })).body.error).toBe('invalid_servings');
		expect((await add(alice.session, { dates, listId: 'alice-list' })).body.error).toBe('invalid_keys');
		expect((await add(alice.session, { dates, keys: [] })).body.error).toBe('invalid_list');
	});
});
