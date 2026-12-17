import { describe, expect, it } from 'vitest';
import { formatLocalizedNumber } from './numberFormat';

describe('locale-aware number formatting', () => {
	it('uses the decimal comma in French', () => {
		expect(formatLocalizedNumber(3.5, 'fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe('3,5');
	});

	it('uses the decimal point in English', () => {
		expect(formatLocalizedNumber(3.5, 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })).toBe('3.5');
	});

	it('uses locale-specific grouping separators', () => {
		expect(formatLocalizedNumber(12345, 'fr-FR')).toBe('12 345');
		expect(formatLocalizedNumber(12345, 'en-US')).toBe('12,345');
	});
});
