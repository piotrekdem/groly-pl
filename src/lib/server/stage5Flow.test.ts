// Stage 5 end to end through the real route handlers: own recipe site, local import,
// saving, planning, preview, adding to the list and the costs, then a sweep showing
// that another account reaches none of it.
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

import { readFileSync } from 'node:fs';
import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { resetRecipeSourceChecksForTests } from './recipeSources';
import * as sourcesRoute from '../../routes/api/recipe-sources/+server';
import * as sourceRoute from '../../routes/api/recipe-sources/[id]/+server';
import * as localImportRoute from '../../routes/api/recipes/import/local/+server';
import * as recipesRoute from '../../routes/api/recipes/+server';
import * as planRoute from '../../routes/api/meal-plan/+server';
import * as previewRoute from '../../routes/api/meal-plan/shopping/preview/+server';
import * as addRoute from '../../routes/api/meal-plan/shopping/+server';
import * as recipeCostRoute from '../../routes/api/recipes/[id]/cost/+server';
import * as planCostRoute from '../../routes/api/meal-plan/cost/+server';
import * as receiptsRoute from '../../routes/api/shopping-hub/receipts/+server';
import * as listsRoute from '../../routes/api/lists/+server';

type Account = { id: string; session: string };
async function account(username: string): Promise<Account> {
	const id = await createUser(username, 'Password123');
	return { id, session: (await login(username, 'Password123'))!.sessionId };
}
function event(who: Account, path: string, method: string, body?: unknown, params: Record<string, string> = {}) {
	const url = new URL(path, 'http://localhost');
	return {
		params, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? who.session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
async function call(handler: (event: never) => Promise<Response> | Response, ...args: Parameters<typeof event>) {
	const response = await handler(event(...args));
	return { status: response.status, body: response.status === 204 ? null : await response.json() };
}

const MONDAY = '2026-12-21';
const TUESDAY = '2026-12-22';
let alice: Account;
let bob: Account;
beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	resetRecipeSourceChecksForTests();
	alice = await account('alice');
	bob = await account('bob');
});

/** Alice's week: a site, an imported recipe in the plan twice, a list, receipt prices. */
async function aliceWeek() {
	const site = await call(sourcesRoute.POST, alice, '/api/recipe-sources', 'POST', { name: 'Mój blog', url: 'https://example.invalid/przepisy', locale: 'pl' });
	expect(site.status).toBe(201);
	const imported = await call(localImportRoute.POST, alice, '/api/recipes/import/local', 'POST', { text: readFileSync('src/lib/server/fixtures/recipes/pl-text.txt', 'utf8') });
	expect(imported.status).toBe(200);
	expect(imported.body).toMatchObject({ title: 'Placki ziemniaczane', servings: 4, imageUrl: null });
	const saved = await call(recipesRoute.POST, alice, '/api/recipes', 'POST', imported.body);
	expect(saved.status).toBe(201);
	const recipeId = saved.body.id as string;
	expect((await call(planRoute.PUT, alice, '/api/meal-plan', 'PUT', { date: MONDAY, recipeId, servings: 2 })).status).toBe(200);
	expect((await call(planRoute.PUT, alice, '/api/meal-plan', 'PUT', { date: TUESDAY, recipeId, servings: 4 })).status).toBe(200);
	const list = await call(listsRoute.POST, alice, '/api/lists', 'POST', { name: 'Dom', description: null, iconId: 'rezept' });
	expect(list.status).toBeLessThan(300);
	const receipt = await call(receiptsRoute.POST, alice, '/api/shopping-hub/receipts', 'POST', {
		storeName: 'Lidl', purchasedAt: Date.now() - 86_400_000, currency: 'PLN',
		items: [{ name: 'Ziemniaki', price: 3, quantity: 1, unit: 'kg' }, { name: 'Jajka', price: 12, quantity: 10 }]
	});
	expect(receipt.status).toBe(201);
	return { siteId: site.body.id as string, recipeId, listId: list.body.id as string };
}

describe('stage 5 end to end', () => {
	it('imports pasted text, plans it, previews and adds the shopping, and prices recipe and week', async () => {
		const { recipeId, listId } = await aliceWeek();
		const dates = [MONDAY, TUESDAY];

		const preview = await call(previewRoute.POST, alice, '/api/meal-plan/shopping/preview', 'POST', { dates, listId, lang: 'pl' });
		expect(preview.status).toBe(200);
		const line = (name: string) => preview.body.lines.find((entry: { name: string }) => entry.name === name);
		// 1 kg for 4 servings, planned for 2 + 4 servings: 1,5 kg; 2 eggs -> 3.
		expect(line('ziemniaków')).toMatchObject({ quantityInfo: '1,5 kg', status: 'add' });
		expect(line('jajka')).toMatchObject({ quantityInfo: '3', status: 'add' });
		expect(line('mąki')).toMatchObject({ quantityInfo: '4,5 łyżki' });

		const keys = preview.body.lines.map((entry: { key: string }) => entry.key);
		const added = await call(addRoute.POST, alice, '/api/meal-plan/shopping', 'POST', { dates, listId, keys });
		expect(added.body).toEqual({ added: keys.length, listId });
		const again = await call(previewRoute.POST, alice, '/api/meal-plan/shopping/preview', 'POST', { dates, listId });
		expect(again.body.lines.every((entry: { status: string }) => entry.status === 'on_list')).toBe(true);

		const recipe = await call(recipeCostRoute.GET, alice, `/api/recipes/${recipeId}/cost`, 'GET', undefined, { id: recipeId });
		expect(recipe.body.totals).toEqual([{ currency: 'PLN', total: 5.4, perServing: 1.35, priced: 2, stale: 0 }]);
		const week = await call(planCostRoute.POST, alice, '/api/meal-plan/cost', 'POST', { dates });
		expect(week.body.meals.map((meal: { totals: Array<{ total: number }> }) => meal.totals[0].total)).toEqual([2.7, 5.4]);
		expect(week.body.totals[0]).toMatchObject({ currency: 'PLN', total: 8.1, perServing: 1.35 });
	});

	it("keeps every stage 5 answer to the account's own data", async () => {
		const { siteId, recipeId, listId } = await aliceWeek();
		const dates = [MONDAY, TUESDAY];

		expect((await call(sourcesRoute.GET, bob, '/api/recipe-sources', 'GET')).body.sources).toEqual([]);
		expect((await call(sourceRoute.PATCH, bob, `/api/recipe-sources/${siteId}`, 'PATCH', { name: 'x' }, { id: siteId })).status).toBe(404);
		expect((await call(sourceRoute.DELETE, bob, `/api/recipe-sources/${siteId}`, 'DELETE', undefined, { id: siteId })).status).toBe(404);
		expect((await call(recipeCostRoute.GET, bob, `/api/recipes/${recipeId}/cost`, 'GET', undefined, { id: recipeId })).status).toBe(404);
		expect((await call(planRoute.PUT, bob, '/api/meal-plan', 'PUT', { date: MONDAY, recipeId, servings: 2 })).status).toBe(404);
		expect((await call(previewRoute.POST, bob, '/api/meal-plan/shopping/preview', 'POST', { dates, listId })).status).toBe(403);
		expect((await call(addRoute.POST, bob, '/api/meal-plan/shopping', 'POST', { dates, listId, keys: [] })).status).toBe(403);
		const bobPreview = await call(previewRoute.POST, bob, '/api/meal-plan/shopping/preview', 'POST', { dates });
		expect(bobPreview.body).toEqual({ days: [], lines: [], listId: null });
		const bobCost = await call(planCostRoute.POST, bob, '/api/meal-plan/cost', 'POST', { dates });
		expect(bobCost.body).toMatchObject({ meals: [], lines: [], totals: [] });
		// Alice's data is untouched.
		expect((await call(sourcesRoute.GET, alice, '/api/recipe-sources', 'GET')).body.sources).toHaveLength(1);
		expect(sqlite.prepare('SELECT COUNT(*) AS count FROM items WHERE list_id = ?').get(listId)).toEqual({ count: 0 });
	});
});
