import { describe, expect, it } from 'vitest';
import { readShoppingSharing, sanitizeShoppingSharing, sharingAllows, sharingAllowsProductName } from './shoppingSharing';
import { sanitizeUserSettingsPatch } from './userSettingsSync';

describe('shoppingSharing validation', () => {
	it('keeps known categories with boolean flags and drops unknown keys', () => {
		expect(sanitizeShoppingSharing({
			catalog: { participants: true, global: false, extra: 'x' },
			prices: {},
			hacker: { global: true }
		})).toEqual({ catalog: { participants: true, global: false }, prices: {} });
	});

	it.each([
		['not an object', 'yes'],
		['array', []],
		['category is not an object', { catalog: true }],
		['flag is not boolean', { prices: { global: 'true' } }],
		['flag is a number', { history: { participants: 1 } }]
	])('rejects %s', (_label, value) => {
		expect(sanitizeShoppingSharing(value)).toBeNull();
	});

	it('is enforced by sanitizeUserSettingsPatch', () => {
		expect(sanitizeUserSettingsPatch({ shoppingSharing: { receipts: { global: true, other: 1 }, unknown: {} } }))
			.toEqual({ shoppingSharing: { receipts: { global: true } } });
		expect(sanitizeUserSettingsPatch({ shoppingSharing: { prices: { global: 'yes' } } })).toBeNull();
		expect(sanitizeUserSettingsPatch({ shoppingSharing: null })).toBeNull();
		expect(sanitizeUserSettingsPatch({ lang: 'pl' })).toEqual({ lang: 'pl' });
	});

	it('treats malformed stored settings as sharing nothing', () => {
		expect(readShoppingSharing('{bad json')).toEqual({});
		expect(readShoppingSharing(JSON.stringify({ shoppingSharing: { prices: { global: 'true' } } }))).toEqual({});
		expect(readShoppingSharing(JSON.stringify({ shoppingSharing: { prices: { global: true } } }))).toEqual({ prices: { global: true } });
	});
});

describe('consent rule', () => {
	it('global shares with everyone, participants only with list participants', () => {
		expect(sharingAllows({ prices: { global: true } }, 'prices', false)).toBe(true);
		expect(sharingAllows({ prices: { participants: true } }, 'prices', false)).toBe(false);
		expect(sharingAllows({ prices: { participants: true } }, 'prices', true)).toBe(true);
		expect(sharingAllows({ catalog: { global: true } }, 'prices', true)).toBe(false);
	});

	it('shows product names next to prices only with catalog or prices consent', () => {
		expect(sharingAllowsProductName({ history: { global: true } }, true)).toBe(false);
		expect(sharingAllowsProductName({ receipts: { global: true } }, true)).toBe(false);
		expect(sharingAllowsProductName({ catalog: { participants: true } }, true)).toBe(true);
		expect(sharingAllowsProductName({ prices: { global: true } }, false)).toBe(true);
	});
});
