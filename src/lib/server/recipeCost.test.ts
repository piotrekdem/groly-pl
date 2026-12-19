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

import { db, sqlite } from '#lib/db';
import { eq } from 'drizzle-orm';
import { createUser, login } from '#lib/auth';
import { listMembers, lists, mealPlanEntries, recipeIngredients, recipes, users } from '#lib/db/schema';
import type { ShoppingSharingConsent } from '#lib/userSettingsTypes';
import type { PlanCost, RecipeCost } from '#lib/recipeCostTypes';
import { ingredientQuantityInfo } from './recipeCost';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as recipeCostRoute from '../../routes/api/recipes/[id]/cost/+server';
import * as planCostRoute from '../../routes/api/meal-plan/cost/+server';

function event(session: string, path: string, method = 'GET', body?: unknown, params: Record<string, string> = {}) {
	const url = new URL(path, 'http://localhost');
	return {
		params, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
type Account = { id: string; session: string };
async function account(username: string): Promise<Account> {
	const id = await createUser(username, 'Password123');
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}
const share = (owner: Account, sharing: ShoppingSharingConsent) =>
	db.update(users).set({ settings: JSON.stringify({ shoppingSharing: sharing }) }).where(eq(users.id, owner.id)).run();
type Line = { name: string; price?: number; quantity?: number; unit?: string | null };
const receipt = (who: Account, storeName: string, purchasedAt: number, currency: 'PLN' | 'EUR', lines: Line[]) =>
	receiptsRoute.POST(event(who.session, '/api/shopping-hub/receipts', 'POST', { storeName, purchasedAt, currency, items: lines }));
const costOf = async (who: Account, recipeId: string, servings?: number) => {
	const response = await recipeCostRoute.GET(event(who.session, `/api/recipes/${recipeId}/cost${servings === undefined ? '' : `?servings=${servings}`}`, 'GET', undefined, { id: recipeId }));
	return { status: response.status, body: await response.json() as RecipeCost & { error?: string } };
};
const planOf = async (who: Account, body: unknown) => {
	const response = await planCostRoute.POST(event(who.session, '/api/meal-plan/cost', 'POST', body));
	return { status: response.status, body: await response.json() as PlanCost & { error?: string } };
};

const RECENT = Date.now() - 5 * 24 * 3600 * 1000;
const STALE = Date.now() - 400 * 24 * 3600 * 1000;

let alice: Account;
let bob: Account;
beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	alice = await account('alice');
	bob = await account('bob');
	const ts = Date.now();
	db.insert(recipes).values([
		{ id: 'soup', userId: alice.id, title: 'Zupa', servings: 4, createdAt: ts, updatedAt: ts },
		{ id: 'crepes', userId: alice.id, title: 'Crêpes', servings: 2, createdAt: ts, updatedAt: ts }
	]).run();
	db.insert(recipeIngredients).values([
		{ id: 's1', recipeId: 'soup', amount: '1', unit: 'kg', name: 'Ziemniaki', sortOrder: 0 },
		{ id: 's2', recipeId: 'soup', amount: '500', unit: 'ml', name: 'Mleko', sortOrder: 1 },
		{ id: 's3', recipeId: 'soup', amount: null, unit: null, name: 'Sól', sortOrder: 2 },
		{ id: 's4', recipeId: 'soup', amount: '1', unit: 'pęczek', name: 'Koperek', sortOrder: 3 },
		{ id: 'c1', recipeId: 'crepes', amount: '250', unit: 'g', name: 'Farine', sortOrder: 0 },
		{ id: 'c2', recipeId: 'crepes', amount: '250', unit: 'ml', name: 'Mleko', sortOrder: 1 }
	]).run();
});

describe('ingredient quantities for the estimate', () => {
	it('writes amounts the shopping-list estimate understands', () => {
		expect(ingredientQuantityInfo(1500, 'g')).toBe('1,5 kg');
		expect(ingredientQuantityInfo(0.25, 'l')).toBe('250 ml');
		expect(ingredientQuantityInfo(3, null)).toBe('3');
		expect(ingredientQuantityInfo(2, 'łyżki')).toBe('2 łyżki');
		expect(ingredientQuantityInfo(null, 'g')).toBeNull();
	});
});

describe('recipe and serving cost', () => {
	it('prices own ingredients, divides by servings and never prices an ingredient without amount', async () => {
		await receipt(alice, 'Lidl', RECENT, 'PLN', [
			{ name: 'Ziemniaki', price: 4, quantity: 2, unit: 'kg' },
			{ name: 'Mleko', price: 4, quantity: 1, unit: 'l' },
			{ name: 'Sól', price: 2 }
		]);
		const { status, body } = await costOf(alice, 'soup');
		expect(status).toBe(200);
		expect(body.servings).toBe(4);
		expect(body.totals).toEqual([{ currency: 'PLN', total: 4, perServing: 1, priced: 2, stale: 0 }]);
		expect(body.lines.find(line => line.name === 'Sól')).toMatchObject({ status: 'unknown_quantity', cost: null });
		expect(body.lines.find(line => line.name === 'Koperek')).toMatchObject({ status: 'no_price' });
		expect(body.missing).toEqual({ no_price: 1, unit_mismatch: 0, unknown_quantity: 1 });
		const doubled = await costOf(alice, 'soup', 8);
		expect(doubled.body.totals[0]).toMatchObject({ total: 8, perServing: 1 });
	});

	it('keeps PLN and EUR apart and marks old prices stale', async () => {
		await receipt(alice, 'Biedronka', STALE, 'PLN', [{ name: 'Mleko', price: 3, quantity: 1, unit: 'l' }]);
		await receipt(alice, 'Carrefour', RECENT, 'EUR', [{ name: 'Farine', price: 1.2, quantity: 1, unit: 'kg' }]);
		const { body } = await costOf(alice, 'crepes');
		expect(body.totals).toEqual([
			{ currency: 'EUR', total: 0.3, perServing: 0.15, priced: 1, stale: 0 },
			{ currency: 'PLN', total: 0.75, perServing: 0.38, priced: 1, stale: 1 }
		]);
		expect(body.lines.find(line => line.name === 'Mleko')?.price).toMatchObject({ stale: true, storeName: 'Biedronka' });
		expect(body.staleAfterMonths).toBe(12);
	});

	it("uses another person's prices only with their consent and never shows another person's recipe", async () => {
		db.insert(lists).values({ id: 'shared', name: 'Dom', ownerId: alice.id, kind: 'shopping', createdAt: 1, updatedAt: 1 }).run();
		db.insert(listMembers).values({ listId: 'shared', userId: bob.id, permission: 'write', status: 'accepted' }).run();
		await receipt(bob, 'Żabka', RECENT, 'PLN', [{ name: 'Ziemniaki', price: 6, quantity: 1, unit: 'kg' }]);
		expect((await costOf(alice, 'soup')).body.totals).toEqual([]);
		share(bob, { catalog: { participants: true }, prices: { participants: true } });
		const shared = await costOf(alice, 'soup');
		expect(shared.body.totals[0]).toMatchObject({ currency: 'PLN', total: 6 });
		expect(shared.body.lines.find(line => line.name === 'Ziemniaki')?.match).toMatchObject({ sourceUsername: 'bob' });
		expect((await costOf(bob, 'soup')).status).toBe(404);
		expect((await costOf(alice, 'soup', 0)).status).toBe(400);
	});
});

describe('meal plan cost', () => {
	it('prices every meal and the summed week, per serving and per currency', async () => {
		await receipt(alice, 'Lidl', RECENT, 'PLN', [
			{ name: 'Ziemniaki', price: 4, quantity: 2, unit: 'kg' },
			{ name: 'Mleko', price: 4, quantity: 1, unit: 'l' }
		]);
		db.insert(mealPlanEntries).values([
			{ id: 'm1', userId: alice.id, date: '2026-12-21', recipeId: 'soup', servings: 2, createdAt: 1, updatedAt: 1 },
			{ id: 'm2', userId: alice.id, date: '2026-12-22', recipeId: 'crepes', servings: 2, createdAt: 2, updatedAt: 2 },
			{ id: 'm3', userId: alice.id, date: '2026-12-23', note: 'Restauracja', createdAt: 3, updatedAt: 3 },
			{ id: 'b1', userId: bob.id, date: '2026-12-21', recipeId: null, note: 'Bob', createdAt: 4, updatedAt: 4 }
		]).run();
		const { status, body } = await planOf(alice, { dates: ['2026-12-21', '2026-12-22', '2026-12-23'] });
		expect(status).toBe(200);
		expect(body.meals.map(meal => [meal.entryId, meal.servings, meal.totals])).toEqual([
			// Half the soup: 500 g potatoes (1,00) + 250 ml milk (1,00).
			['m1', 2, [{ currency: 'PLN', total: 2, perServing: 1, priced: 2, stale: 0 }]],
			['m2', 2, [{ currency: 'PLN', total: 1, perServing: 0.5, priced: 1, stale: 0 }]]
		]);
		// Milk of both meals is bought once: 500 ml.
		expect(body.lines.find(line => line.name === 'Mleko')).toMatchObject({ quantityInfo: '500 ml', cost: 2 });
		expect(body.totals).toEqual([{ currency: 'PLN', total: 3, perServing: 0.75, priced: 2, stale: 0 }]);
		expect(body.servings).toBe(4);
		expect(JSON.stringify(body)).not.toContain('Bob');
		expect((await planOf(alice, { dates: ['x'] })).status).toBe(400);
	});
});
