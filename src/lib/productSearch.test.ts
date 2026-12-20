import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { foldSearchText, searchProducts } from './productSearch';

type P = { id: string; name: string; names?: Array<{ name: string }>; receiptNames?: string[]; storeCodes?: Array<{ code: string }>; boughtDaysAgo: number };
const PRODUCTS: P[] = [
	{ id: 'a', name: 'Śliwki węgierki', names: [{ name: 'Prunes' }, { name: 'Plums' }, { name: 'Zwetschgen' }], boughtDaysAgo: 2 },
	{ id: 'b', name: 'Masło', names: [{ name: 'Beurre' }, { name: 'Butter' }], receiptNames: ['BEURRE DOUX PRESIDENT'], boughtDaysAgo: 40 },
	{ id: 'c', name: 'Ser Emmental', names: [{ name: 'Emmental râpé' }], storeCodes: [{ code: '0134929' }], boughtDaysAgo: 3 },
	{ id: 'd', name: 'Kasza jaglana', boughtDaysAgo: 1 },
	{ id: 'e', name: 'Płyn do mycia naczyń', names: [{ name: 'Liquide vaisselle' }], boughtDaysAgo: 5 }
];
const ids = (list: P[]) => list.map(product => product.id);
const search = (query: string, list = PRODUCTS) => ids(searchProducts(list, query));

describe('live product search', () => {
	it('folds case and diacritics after NFD', () => {
		expect(foldSearchText('Śliwki ŁOSOŚ Crème Brûlée Straße')).toBe('sliwki losos creme brulee strasse');
	});

	it('narrows the list from the first letter on, without a search button', () => {
		expect(search('')).toEqual(['a', 'b', 'c', 'd', 'e']);
		// 1, 2, 3 and 4 letters: "s", "sl", "sli", "sliw" (no accents typed).
		// Word starts (Śliwki, Ser) before letters inside a word, each group in the given order.
		expect(search('s')).toEqual(['a', 'c', 'b', 'd', 'e']);
		expect(search('sl')).toEqual(['a', 'b']);
		expect(search('sli')).toEqual(['a']);
		expect(search('sliw')).toEqual(['a']);
		expect(search('ŚLIW')).toEqual(['a']);
	});

	it('finds translations, names printed on receipts and shop article codes; word starts rank first', () => {
		expect(search('butt')).toEqual(['b']);
		expect(search('doux')).toEqual(['b']);
		expect(search('01349')).toEqual(['c']);
		expect(search('rape')).toEqual(['c']);
		expect(search('vaiss')).toEqual(['e']);
		// "na" starts "naczyń" (e) and is inside "jaglana" (d).
		expect(search('na')).toEqual(['e', 'd']);
		expect(search('zzz')).toEqual([]);
	});

	it('works together with the period filter and keeps the chosen order inside each group', () => {
		const lastMonth = PRODUCTS.filter(product => product.boughtDaysAgo <= 30);
		expect(search('b', lastMonth)).toEqual([]);
		expect(search('b', PRODUCTS)).toEqual(['b']);
		expect(search('e', lastMonth)).toEqual(['c', 'a', 'e']);
		const page = readFileSync('src/routes/zakupy-ceny/+page.svelte', 'utf8');
		expect(page).toContain('const visibleProducts = $derived(searchProducts(recentProducts, productSearch, shown));');
		expect(page).toContain('{#each visibleProducts as product (product.id)}');
		expect(page).toContain('data-testid="product-search-clear"');
	});
});
