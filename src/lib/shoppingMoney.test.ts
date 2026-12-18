import { describe, expect, it } from 'vitest';
import { defaultShoppingCurrency, formatMoney, formatQuantity, numberLocale, parseShoppingCurrency, roundMoney, sumMoney, unitPrice } from './shoppingMoney';

const plain = (value: string) => value.replace(/[\u00a0\u202f]/g, ' ');

describe('unitPrice', () => {
	it('divides by the real quantity, also below one', () => {
		expect(unitPrice(7, 0.35)).toBeCloseTo(20, 10);
		expect(unitPrice(4.99, 1)).toBe(4.99);
		expect(unitPrice(12, 3)).toBe(4);
	});

	it('returns null when the quantity is unknown or invalid', () => {
		expect(unitPrice(5, 0)).toBeNull();
		expect(unitPrice(5, -1)).toBeNull();
		expect(unitPrice(5, Number.NaN)).toBeNull();
		expect(unitPrice(Number.POSITIVE_INFINITY, 1)).toBeNull();
	});
});

describe('roundMoney', () => {
	it('fixes binary float sums', () => {
		expect(0.1 + 0.2).not.toBe(0.3);
		expect(roundMoney(0.1 + 0.2)).toBe(0.3);
		expect(sumMoney([0.1, 0.2])).toBe(0.3);
		expect(sumMoney([1.15, 2.2, 3.35])).toBe(6.7);
	});

	it('rounds half away from zero to whole cents', () => {
		expect(roundMoney(1.005)).toBe(1.01);
		expect(roundMoney(2.675)).toBe(2.68);
		expect(roundMoney(-1.005)).toBe(-1.01);
		expect(roundMoney(10)).toBe(10);
		expect(roundMoney(-0.001)).toBe(0);
		expect(roundMoney(Number.NaN)).toBe(0);
	});
});

describe('currency', () => {
	it('accepts only PLN and EUR', () => {
		expect(parseShoppingCurrency(' pln ')).toBe('PLN');
		expect(parseShoppingCurrency('EUR')).toBe('EUR');
		expect(parseShoppingCurrency('USD')).toBeNull();
		expect(parseShoppingCurrency(1)).toBeNull();
	});

	it('defaults to PLN for Polish and EUR otherwise', () => {
		expect(defaultShoppingCurrency('pl')).toBe('PLN');
		expect(defaultShoppingCurrency('fr')).toBe('EUR');
		expect(defaultShoppingCurrency('de')).toBe('EUR');
	});
});

describe('formatting follows the app language', () => {
	it.each([
		['pl', 'PLN', '12,50 zł'],
		['pl', 'EUR', '12,50 €'],
		['fr', 'EUR', '12,50 €'],
		['de', 'EUR', '12,50 €'],
		['en', 'EUR', '€12.50'],
		['en', 'PLN', 'PLN 12.50']
	])('%s %s', (language, currency, expected) => {
		expect(plain(formatMoney(12.5, currency, language))).toBe(expected);
	});

	it('formats quantities with the local decimal separator', () => {
		expect(formatQuantity(0.35, 'pl')).toBe('0,35');
		expect(formatQuantity(0.35, 'en')).toBe('0.35');
		expect(numberLocale('xx')).toBe('en-GB');
	});
});
