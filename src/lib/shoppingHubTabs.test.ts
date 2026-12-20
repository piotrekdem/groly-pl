import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HUB_TABS } from './shoppingHubTabs';

const messages = (lang: string) => JSON.parse(readFileSync(`messages/${lang}.json`, 'utf8')) as Record<string, string>;

describe('shopping hub tabs', () => {
	it('shows Receipts | List estimate | Products, with labels in all four languages', () => {
		expect(HUB_TABS.map(tab => tab.id)).toEqual(['overview', 'estimate', 'products']);
		expect(HUB_TABS.map(tab => messages('pl')[tab.label])).toEqual(['Paragony', 'Kosztorys listy', 'Produkty']);
		for (const lang of ['fr', 'en', 'de']) for (const tab of HUB_TABS) expect(messages(lang)[tab.label]).toBeTruthy();
	});

	it('keeps the list estimate out of the receipts tab', () => {
		const page = readFileSync('src/routes/zakupy-ceny/+page.svelte', 'utf8');
		const receipts = page.slice(page.indexOf("{#if section === 'overview'}"), page.indexOf("{:else if section === 'estimate'}"));
		const estimate = page.slice(page.indexOf("{:else if section === 'estimate'}"), page.indexOf("{:else if section === 'products'}"));
		expect(receipts).not.toContain('hub-estimate-title');
		expect(estimate).toContain('hub-estimate-title');
		expect(estimate).toContain('<ListEstimatePanel');
	});
});
