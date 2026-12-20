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

import { readFileSync } from 'node:fs';
import { db, sqlite } from '#lib/db';
import { createUser, login } from '#lib/auth';
import { shoppingProductNames, shoppingProducts } from '#lib/db/schema';
import { fillProductTranslations, fillTranslations, translationSource, type Translator } from './productTranslations';
import { readTranslationAnswer, translationRequest, translatorFor } from './translationEngine';
import * as namesRoute from '../../routes/api/shopping-hub/names/+server';

let alice: { id: string; session: string };
let seq = 0;
function event(session: string, method: string, body?: unknown) {
	const url = new URL('/api/shopping-hub/names', 'http://localhost');
	return {
		params: {}, url, route: { id: null }, locals: {},
		request: new Request(url, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
		cookies: { get: (key: string) => key === 'session' ? session : undefined, set: () => {}, delete: () => {} },
		getClientAddress: () => '127.0.0.1'
	} as never;
}
const product = (name: string, nameLocale: 'pl' | 'fr' | 'en' | 'de') => {
	const id = `p${++seq}`;
	db.insert(shoppingProducts).values({ id, userId: alice.id, name, nameLocale, brand: null, barcode: null, unit: null, createdAt: 1, updatedAt: 1 }).run();
	return id;
};
const name = (productId: string, locale: 'pl' | 'fr' | 'en' | 'de', text: string, source: 'auto' | 'manual' | 'receipt') =>
	db.insert(shoppingProductNames).values({ id: `n${++seq}`, userId: alice.id, productId, locale, name: text, normalizedName: text.toLowerCase(), source, createdAt: 1, updatedAt: 1 }).run();
const names = (id: string) => Object.fromEntries((sqlite.prepare("SELECT locale, name, source FROM shopping_product_names WHERE product_id = ? AND source != 'receipt' ORDER BY locale").all(id) as Array<{ locale: string; name: string; source: string }>)
	.map(row => [row.locale, `${row.name} (${row.source})`]));
const json = async (response: Response) => ({ status: response.status, ...(await response.json()) });

beforeEach(async () => {
	sqlite.exec('DELETE FROM users');
	const id = await createUser('alice', 'Password123');
	alice = { id, session: (await login('alice', 'Password123'))!.sessionId };
});

describe('one "Zapisz" for the four languages', () => {
	it('saves every changed language at once and an emptied field gives the automatic name back', async () => {
		const id = product('Mleko', 'pl');
		const saved = await json(await namesRoute.PATCH(event(alice.session, 'PATCH', { productId: id, names: { fr: 'Lait entier', de: 'Vollmilch' } })));
		expect(saved.status).toBe(200);
		expect(names(id)).toMatchObject({ fr: 'Lait entier (manual)', de: 'Vollmilch (manual)', en: 'Milk (auto)' });
		await namesRoute.PATCH(event(alice.session, 'PATCH', { productId: id, names: { fr: '', pl: 'Mleko 3,2%' } }));
		expect(names(id)).toMatchObject({ fr: 'Lait 3,2% (auto)', de: 'Vollmilch (manual)' });
		expect(sqlite.prepare('SELECT name FROM shopping_products WHERE id = ?').get(id)).toEqual({ name: 'Mleko 3,2%' });
	});

	it('writes nothing when one name clashes with another product', async () => {
		const milk = product('Mleko', 'pl');
		product('Masło', 'pl');
		const before = names(milk);
		expect((await namesRoute.PATCH(event(alice.session, 'PATCH', { productId: milk, names: { fr: 'Lait cru', de: 'Masło' } }))).status).toBe(409);
		expect(names(milk)).toEqual(before);
		expect((await namesRoute.PATCH(event(alice.session, 'PATCH', { productId: milk, names: { xx: 'a' } }))).status).toBe(400);
	});

	it('has one save button under the fields and a neutral placeholder for empty languages', () => {
		const page = readFileSync('src/routes/zakupy-ceny/+page.svelte', 'utf8');
		const section = page.slice(page.indexOf('data-testid="product-names-form"'), page.indexOf('</form>', page.indexOf('data-testid="product-names-form"')));
		expect(section.match(/\{t\.shopping_names_save\}/gu)).toHaveLength(1);
		expect(section).toContain("placeholder={entry ? '' : t.shopping_names_no_translation}");
		expect(section).not.toContain('placeholder={selectedProduct.name}');
		const messages = (lang: string) => JSON.parse(readFileSync(`messages/${lang}.json`, 'utf8')).shopping_names_no_translation;
		expect(['pl', 'fr', 'en', 'de'].map(messages)).toEqual(['Brak tłumaczenia', 'Pas de traduction', 'No translation', 'Keine Übersetzung']);
	});
});

describe('filling the missing translations', () => {
	it('prefers the interface language, then a name typed by the user, then automatic and receipt names', () => {
		const row = (locale: string, text: string, source: string) => ({ locale, name: text, source }) as never;
		const base = { name: 'Mleko', nameLocale: 'pl' as const };
		expect(translationSource(base, [row('fr', 'Lait', 'manual')], 'fr')).toEqual({ locale: 'fr', name: 'Lait' });
		expect(translationSource(base, [row('fr', 'Lait', 'manual')], 'de')).toEqual({ locale: 'pl', name: 'Mleko' });
		expect(translationSource({ name: 'X', nameLocale: null as never }, [row('en', 'Milk', 'auto'), row('fr', 'LAIT 1L', 'receipt')], 'fr')).toEqual({ locale: 'en', name: 'Milk' });
		expect(translationSource({ name: 'X', nameLocale: null as never }, [row('fr', 'LAIT DEMI ECREME 1L', 'receipt')], 'pl')).toEqual({ locale: 'fr', name: 'LAIT DEMI ECREME' });
	});

	it('fills only the empty languages from the dictionary and never touches names typed by the user', async () => {
		const id = product('Zzz napój', 'pl');
		name(id, 'fr', 'Lait', 'manual');
		name(id, 'en', 'My milk', 'manual');
		const result = await fillProductTranslations(db, alice.id, id, 'fr', null);
		expect(result).toEqual({ filled: 1, aiFilled: 0, missing: [] });
		expect(names(id)).toEqual({ fr: 'Lait (manual)', en: 'My milk (manual)', de: 'Milch (auto)' });
	});

	it('asks the AI engine only for what the dictionary left, ignores extra keys and raw copies, and survives its failure', async () => {
		const id = product('Galette bretonne', 'fr');
		const asked: unknown[] = [];
		const translator: Translator = async (source, missing) => { asked.push([source, missing]); return { pl: 'Ciastka bretońskie', en: 'Galette bretonne', fr: 'Autre' }; };
		const result = await fillProductTranslations(db, alice.id, id, 'pl', translator);
		expect(asked).toEqual([[{ locale: 'fr', name: 'Galette bretonne' }, ['pl', 'en', 'de']]]);
		expect(result).toEqual({ filled: 0, aiFilled: 1, missing: ['en', 'de'] });
		expect(names(id)).toEqual({ pl: 'Ciastka bretońskie (auto)' });
		const failing: Translator = async () => { throw new Error('down'); };
		const tomato = product('Tomate', 'fr');
		expect(await fillProductTranslations(db, alice.id, tomato, 'fr', failing)).toMatchObject({ filled: 3, aiFilled: 0 });
	});

	it('fills the whole catalog in one go and needs no engine', async () => {
		product('Tomate', 'fr');
		product('Galette bretonne', 'fr');
		const answer = await json(await fillTranslations(db, alice.id, { action: 'fill', locale: 'pl' }, null));
		expect(answer).toMatchObject({ status: 200, ok: true, filled: 3, aiFilled: 0, products: 1, remaining: 1 });
		expect((await fillTranslations(db, alice.id, { action: 'fill', locale: 'xx' }, null)).status).toBe(400);
		expect((await fillTranslations(db, alice.id, { action: 'fill', locale: 'pl', productId: 'nope' }, null)).status).toBe(404);
		// Without an AI engine chosen by the administrator there is no translator.
		expect(translatorFor(db, alice.id)).toBeNull();
	});

	it('asks the engine for the missing keys only and reads only those back', () => {
		const request = translationRequest('m', { locale: 'fr', name: 'Galette' }, ['pl', 'de']);
		expect(request.messages[0].content).toContain('"pl" (Polish), "de" (German)');
		expect(request.messages[0].content).not.toContain('"en"');
		expect(readTranslationAnswer('```json\n{"pl":"Galeta","de":"Galette","en":"x"}\n```', ['pl', 'de'])).toEqual({ pl: 'Galeta', de: 'Galette' });
		expect(readTranslationAnswer('nonsense', ['pl'])).toBeNull();
	});
});
