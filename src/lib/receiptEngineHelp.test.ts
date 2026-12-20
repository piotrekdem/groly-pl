import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import pl from '../../messages/pl.json';
import fr from '../../messages/fr.json';
import en from '../../messages/en.json';
import de from '../../messages/de.json';
import EngineHelp from '#lib/components/receiptEngine/EngineHelp.svelte';
import { HELP_LINKS, helpFor, helpMessageKeys } from './receiptEngineHelp';

describe('help to get a key and an address', () => {
	it('shows the steps of the chosen engine or preset', () => {
		const ids = (...args: Parameters<typeof helpFor>) => helpFor(...args).map(guide => guide.id);
		expect(ids('azure')).toEqual(['azure']);
		expect(ids('openai', 'gemini')).toEqual(['gemini']);
		expect(ids('openai', 'openrouter')).toEqual(['openrouter']);
		expect(ids('openai', 'ollama')).toEqual(['local']);
		expect(ids('openai', 'llama_server')).toEqual(['local']);
		expect(ids('openai', null)).toEqual(['gemini', 'openrouter', 'local']);
		expect(ids('tesseract')).toEqual([]);
		expect(ids('local_model')).toEqual([]);
		for (const guide of helpFor('openai')) expect(guide.steps.length).toBeGreaterThanOrEqual(3);
		expect(helpFor('azure')[0].steps).toHaveLength(4);
	});

	it('links only to the official pages, opened in a new tab without opener or referrer', () => {
		const azure = render(EngineHelp, { props: { engine: 'azure' } }).body;
		expect(azure).toContain(`href="${HELP_LINKS.azureAccount}"`);
		expect(azure).toContain(`href="${HELP_LINKS.azurePortal}"`);
		// The link stands apart from the sentence before it.
		expect(azure).toMatch(/\.(?:<!--[^>]*-->)* <a /u);
		const all = [azure, render(EngineHelp, { props: { engine: 'openai', preset: null } }).body].join('');
		expect(all).toContain('href="https://aistudio.google.com/apikey"');
		expect(all).toContain('href="https://openrouter.ai/keys"');
		const anchors = all.match(/<a [^>]*>/gu)!;
		expect(anchors).toHaveLength(4);
		for (const anchor of anchors) {
			expect(anchor).toContain('target="_blank"');
			expect(anchor).toContain('rel="noopener noreferrer"');
		}
		// The local guide needs no key and points to the host or the home network.
		const local = render(EngineHelp, { props: { engine: 'openai', preset: 'ollama' } }).body;
		expect(local).not.toContain('<a ');
		expect(local).toContain('host.docker.internal');
		expect(render(EngineHelp, { props: { engine: 'tesseract' } }).body).not.toContain('engine-help');
	});

	it('has every new text in the four languages', () => {
		const keys = [...helpMessageKeys(), 'shopping_scan_row_unconfirmed_arithmetic', 'shopping_scan_row_unconfirmed_low_confidence'];
		for (const [lang, messages] of Object.entries({ pl, fr, en, de }) as Array<[string, Record<string, string>]>) {
			for (const key of keys) expect(messages[key]?.trim(), `${lang}: ${key}`).toBeTruthy();
		}
	});
});
