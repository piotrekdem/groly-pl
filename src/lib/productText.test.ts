import { describe, expect, it } from 'vitest';
import { foldProductText, normalizeProductText } from './productText';

describe('product text normalization', () => {
	it('folds Polish, French and German letters', () => {
		expect(foldProductText('Łódź Żółć')).toBe('lodz zolc');
		expect(foldProductText('Crème brûlée')).toBe('creme brulee');
		expect(foldProductText('Weißbrot Müsli')).toBe('weissbrot musli');
		expect(foldProductText('Œufs')).toBe('oeufs');
	});

	it('keeps digits and letters and collapses everything else', () => {
		expect(normalizeProductText('  Mleko 3,2% Łaciate  ')).toBe('mleko 3 2 laciate');
		expect(normalizeProductText('Sos słodko-kwaśny')).toBe('sos slodko kwasny');
		expect(normalizeProductText('Ser żółty 0,35 kg')).toBe('ser zolty 0 35 kg');
	});

	it('never collapses different names to the same empty key', () => {
		expect(normalizeProductText('Masło')).toBe('maslo');
		expect(normalizeProductText('Chleb')).toBe('chleb');
		expect(normalizeProductText('Masło')).not.toBe(normalizeProductText('Chleb'));
		expect(normalizeProductText('ABC 123')).toBe('abc 123');
	});

	it('returns an empty string for punctuation only', () => {
		expect(normalizeProductText(' -.,% ')).toBe('');
	});
});
