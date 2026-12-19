import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { readFileSync } from 'node:fs';
import { sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { parseRecipeHtml } from './recipeImport';
import * as localRoute from '../../routes/api/recipes/import/local/+server';

const fixture = (name: string) => readFileSync(`src/lib/server/fixtures/recipes/${name}`, 'utf8');

function event(session: string | undefined, body: BodyInit, headers: Record<string, string> = {}) {
	const url = new URL('/api/recipes/import/local', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, { method: 'POST', headers, body }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
const post = async (session: string | undefined, body: BodyInit, headers?: Record<string, string>) => {
	const response = await localRoute.POST(event(session, body, headers));
	return { status: response.status, body: await response.json() };
};
const fileForm = (content: BlobPart, name: string, type = 'text/html') => {
	const form = new FormData();
	form.set('file', new File([content], name, { type }));
	return form;
};

describe('recipe pages without schema data', () => {
	it('reads a Polish blog post and leaves out the menu, notes and footer', () => {
		const recipe = parseRecipeHtml(fixture('pl-blog.html'), 'https://example.invalid/zupa')!;
		expect(recipe).toMatchObject({ title: 'Zupa pomidorowa z ryżem', servings: 6, prepTime: 15, cookTime: 40 });
		expect(recipe.ingredients.slice(0, 2)).toEqual([
			{ amount: '1,5', unit: 'l', name: 'bulionu warzywnego' },
			{ amount: '500', unit: 'g', name: 'passaty pomidorowej' }
		]);
		expect(recipe.ingredients).toHaveLength(6);
		expect(recipe.steps.map(step => step.text)).toEqual([
			'Bulion zagotuj w dużym garnku.',
			'Dodaj passatę i koncentrat, gotuj 15 minut.',
			'Ryż ugotuj osobno i dodaj do talerzy.'
		]);
		const all = JSON.stringify(recipe);
		for (const leftOut of ['Obiady', 'zamrozić', 'redakcja', 'tracker']) expect(all).not.toContain(leftOut);
	});

	it('reads a French page with bold headings, line breaks and numbered steps', () => {
		const recipe = parseRecipeHtml(fixture('fr-page.html'))!;
		expect(recipe).toMatchObject({ title: 'Quiche lorraine', servings: 4, prepTime: 20, cookTime: 70, imageUrl: null });
		expect(recipe.ingredients).toContainEqual({ amount: '200', unit: 'g', name: 'lardons' });
		expect(recipe.ingredients).toContainEqual({ amount: '2', unit: 'c. à soupe', name: "huile d'olive" });
		expect(recipe.ingredients).toContainEqual({ amount: '20', unit: 'cl', name: 'crème fraîche' });
		expect(recipe.steps.map(step => step.text)).toEqual([
			'Préchauffer le four à 180 °C.',
			'Faire revenir les lardons.',
			'Battre les œufs avec la crème, verser sur la pâte et cuire.'
		]);
		expect(JSON.stringify(recipe)).not.toContain('merci');
	});

	it('reads a German recipe-plugin block with one meta line', () => {
		const recipe = parseRecipeHtml(fixture('de-plugin.html'))!;
		expect(recipe).toMatchObject({ title: 'Knoblauchnudeln', servings: 2, prepTime: 10, cookTime: 15 });
		expect(recipe.ingredients).toEqual([
			{ amount: '250', unit: 'g', name: 'Spaghetti' },
			{ amount: '3', unit: 'Zehen', name: 'Knoblauch' },
			{ amount: '2', unit: 'EL', name: 'Olivenöl' },
			{ amount: '1', unit: 'Prise', name: 'Salz' }
		]);
		expect(recipe.steps).toHaveLength(2);
	});

	it('finds nothing on a page that is not a recipe', () => {
		expect(parseRecipeHtml('<html><h1>O nas</h1><p>Jesteśmy małą firmą.</p></html>')).toBeNull();
	});
});

describe('local recipe import endpoint', () => {
	let session: string;
	const fetchSpy = vi.fn();
	beforeEach(async () => {
		sqlite.exec('DELETE FROM users');
		await createUser('alice', 'Password123');
		session = (await login('alice', 'Password123'))!.sessionId;
		vi.stubGlobal('fetch', fetchSpy);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		fetchSpy.mockReset();
	});

	it('needs a signed-in person', async () => {
		expect((await post(undefined, JSON.stringify({ text: 'x' }), { 'Content-Type': 'application/json' })).status).toBe(401);
	});

	it('imports an uploaded HTML file without opening any address or image', async () => {
		const result = await post(session, fileForm(fixture('pl-blog.html'), 'zupa.html'));
		expect(result.status).toBe(200);
		expect(result.body).toMatchObject({ title: 'Zupa pomidorowa z ryżem', servings: 6, imageUrl: null, sourceUrl: '' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('imports a text file and pasted text', async () => {
		const file = await post(session, fileForm(fixture('en-text.txt'), 'recipe.txt', 'text/plain'));
		expect(file.status).toBe(200);
		expect(file.body.ingredients.length).toBeGreaterThan(2);
		const pasted = await post(session, JSON.stringify({ text: fixture('pl-text.txt') }), { 'Content-Type': 'application/json' });
		expect(pasted.status).toBe(200);
		expect(pasted.body.steps.length).toBeGreaterThan(0);
		const form = new FormData();
		form.set('text', fixture('pl-text.txt'));
		expect((await post(session, form)).status).toBe(200);
	});

	it('refuses empty, binary, oversized and non-recipe input', async () => {
		const asJson = { 'Content-Type': 'application/json' };
		expect((await post(session, JSON.stringify({ text: '  ' }), asJson)).body.error).toBe('INVALID_REQUEST');
		expect((await post(session, '{', asJson)).status).toBe(400);
		expect((await post(session, fileForm(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]), 'x.png', 'image/png'))).status).toBe(415);
		expect((await post(session, fileForm('a'.repeat(2 * 1024 * 1024 + 1), 'big.txt', 'text/plain'))).body.error).toBe('FILE_TOO_LARGE');
		expect((await post(session, JSON.stringify({ text: 'a'.repeat(100_001) }), asJson)).body.error).toBe('TEXT_TOO_LONG');
		const none = await post(session, JSON.stringify({ text: 'Dzień dobry, to tylko zwykła wiadomość.' }), asJson);
		expect(none).toMatchObject({ status: 422, body: { error: 'NO_RECIPE_FOUND' } });
	});
});
