import { describe, expect, it } from 'vitest';
import { RECEIPT_EXTRACTION_SCHEMA, jsonFromText, validateExtraction } from './schema';

describe('ReceiptExtraction validator', () => {
	it('accepts a strict answer and fills the optional fields', () => {
		const value = validateExtraction({
			storeName: ' E.Leclerc ', purchasedAt: '2026-12-19T17:15:00', currency: 'eur', total: 7.4, itemCount: 2, subtotalHT: null, receiptNumber: ' Ticket 0325 ',
			items: [{ name: 'Café moulu', code: '3410532200668', quantity: 2, unit: null, unitPrice: 2.5, amount: 5, discount: 0, vat: 'A', confidence: 0.97 },
				{ name: 'Tomates', quantity: 0.85, unit: 'KG', amount: '2,40', discount: -0.1 }]
		});
		expect(value).toEqual({
			storeName: 'E.Leclerc', purchasedAt: '2026-12-19T17:15', currency: 'EUR', total: 7.4, itemCount: 2, subtotalHT: null, receiptNumber: 'Ticket 0325',
			items: [
				{ name: 'Café moulu', code: '3410532200668', quantity: 2, unit: null, unitPrice: 2.5, amount: 5, discount: 0, vat: 'A', confidence: 97 },
				{ name: 'Tomates', code: null, quantity: 0.85, unit: 'kg', unitPrice: null, amount: 2.4, discount: 0.1, vat: null, confidence: null }
			]
		});
	});

	it('keeps the generic names of an item in the four languages, without empty or letterless ones', () => {
		const value = validateExtraction({ items: [
			{ name: 'TOMATE GRAPPE', amount: 2.99, names: { pl: 'Pomidor', fr: ' Tomate ', en: 'Tomato', de: null, es: 'Tomate' } },
			{ name: 'X', amount: 1, names: { pl: '123', fr: '' } },
			{ name: 'Y', amount: 1, names: 'Pomidor' }
		] })!;
		expect(value.items.map(item => item.names ?? null)).toEqual([{ pl: 'Pomidor', fr: 'Tomate', en: 'Tomato' }, null, null]);
	});

	it('keeps a receipt number and refuses card, phone and digit-less values', () => {
		const number = (receiptNumber: unknown) => validateExtraction({ items: [], receiptNumber })!.receiptNumber;
		expect(number('TRANS-NO 4711')).toBe('TRANS-NO 4711');
		expect(number('Nr 0042/2026')).toBe('0042/2026');
		expect(number('Beleg-Nr. 12')).toBe('Beleg-Nr. 12');
		for (const bad of ['**** **** **** 1234', 'XXXXXXXXXXXX1234', '+33 1 23 45 67 89', '01 23 45 67 89', '4970 1012 3456 7890', 'TICKET', '', null, 42]) expect(number(bad)).toBeNull();
	});

	it('drops lines without a name or an amount and refuses what is not a receipt', () => {
		const value = validateExtraction({ items: [{ name: '', amount: 1 }, { name: 'X', amount: 'abc' }, { name: 'OK', amount: 1, quantity: -3, confidence: 85 }, 'nope'] });
		expect(value?.items).toEqual([{ name: 'OK', code: null, quantity: 1, unit: null, unitPrice: null, amount: 1, discount: 0, vat: null, confidence: 85 }]);
		expect(value).toMatchObject({ storeName: null, purchasedAt: null, currency: null, total: null, itemCount: null });
		for (const bad of [null, 'text', [], { items: 'x' }, { items: new Array(301).fill({ name: 'a', amount: 1 }) }]) expect(validateExtraction(bad)).toBeNull();
	});

	it('nulls malformed dates, currencies, counts and huge amounts', () => {
		const value = validateExtraction({ purchasedAt: '19/12/2026', currency: 'EURO', itemCount: 2.5, total: 1e9, items: [{ name: 'A\u0000B', amount: 1 }] });
		expect(value).toMatchObject({ purchasedAt: null, currency: null, itemCount: null, total: null, items: [{ name: 'A B' }] });
	});

	it('finds the JSON in a fenced or chatty answer', () => {
		expect(jsonFromText('{"a":1}')).toEqual({ a: 1 });
		expect(jsonFromText('Here you go:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
		expect(jsonFromText('Result: {"a":3} hope it helps')).toEqual({ a: 3 });
		expect(jsonFromText('no json')).toBeNull();
	});

	it('writes the schema for strict mode: every property required, no extra properties', () => {
		expect(RECEIPT_EXTRACTION_SCHEMA.required).toEqual(Object.keys(RECEIPT_EXTRACTION_SCHEMA.properties));
		const item = RECEIPT_EXTRACTION_SCHEMA.properties.items.items;
		expect(item.required).toEqual(Object.keys(item.properties));
		expect(item.additionalProperties).toBe(false);
	});
});
