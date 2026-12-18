import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The app must build inside a closed container, so inlang plugins are loaded
// from node_modules instead of a CDN.
describe('inlang project settings', () => {
	const settings = JSON.parse(readFileSync(resolve('project.inlang/settings.json'), 'utf8')) as { modules?: string[] };

	it('does not load any plugin from the network', () => {
		expect(settings.modules?.length).toBeGreaterThan(0);
		for (const module of settings.modules ?? []) expect(module).not.toMatch(/^https?:/i);
	});

	it('points every plugin at an installed local file', () => {
		for (const module of settings.modules ?? []) expect(existsSync(resolve(module))).toBe(true);
	});
});
