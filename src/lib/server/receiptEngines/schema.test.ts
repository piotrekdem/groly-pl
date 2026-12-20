import { describe, expect, it } from 'vitest';
import { RECEIPT_EXTRACTION_SCHEMA, jsonFromText, validateExtraction } from './schema';

describe('ReceiptExtraction validator', () => {
	it('accepts a strict answer and fills the optional fields', () => {
		const value = validateExtraction({
			storeName: ' E.Leclerc ', purchasedAt: '2026-12-19T17:15:00', currency: 'eur', total: 7.4, itemCount: 2, subtotalHT: null,
			items: [{ name: 'Café moulu', code: '3410532200668', quantity: 2, unit: null, unitPrice: 2.5, amount: 5, discount: 0, vat: 'A', confidence: 0.97 },
				{ name: 'Tomates', quantity: 0.85, unit: 'KG', amount: '2,40', discount: -0.1 }]
		});
		expect(value).toEqual({
			storeName: 'E.Leclerc', purchasedAt: '2026-12-19T17:15', currency: 'EUR', total: 7.4, itemCount: 2, subtotalHT: null,
			items: [
				{ name: 'Café moulu', code: '3410532200668', quantity: 2, unit: null, unitPrice: 2.5, amount: 5, discount: 0, vat: 'A', confidence: 97 },
				{ name: 'Tomates', code: null, quantity: 0.85, unit: 'kg', unitPrice: null, amount: 2.4, discount: 0.1, vat: null, confidence: null }
			]
		});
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
