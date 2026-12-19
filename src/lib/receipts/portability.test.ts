import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	PortabilityError, buildPreview, guessMapping, importRequestId, missingFields, parseAmount, parseCsv, parseDateTime, parseQuantity, portablePayload, readPortableFile, emptyMapping
} from './portability';

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');

describe('reading export files', () => {
	it('reads semicolon CSV with quotes, doubled quotes and a BOM', () => {
		expect(parseCsv('\uFEFFa;b;c\n1;"x;""y""";3\r\n\n4;5;6')).toEqual([['a', 'b', 'c'], ['1', 'x;"y"', '3'], ['4', '5', '6']]);
		expect(parseCsv('a,b\n"line\nbreak",2')).toEqual([['a', 'b'], ['line\nbreak', '2']]);
		expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
	});

	it('turns the synthetic CSV export into one row per line', () => {
		const table = readPortableFile(fixture('portability-export.csv'), 'zakupy.csv');
		expect(table.format).toBe('csv');
		expect(table.columns).toEqual(['Data zakupu', 'Godzina', 'Nazwa sklepu', 'Numer paragonu', 'Nazwa produktu', 'Ilość', 'Cena jednostkowa', 'Wartość rabatu', 'Wartość', 'Waluta', 'EAN']);
		expect(table.rows).toHaveLength(7);
		expect(table.rows[1]['Nazwa produktu']).toBe('CHLEB ŻYTNI "WIEJSKI"');
	});

	it('flattens a nested JSON export, repeating the receipt fields on each article', () => {
		const table = readPortableFile(fixture('portability-export.json'), 'export.json');
		expect(table.format).toBe('json');
		expect(table.rows).toHaveLength(4);
		expect(table.rows[0]).toMatchObject({ date: '2026-12-05T18:07:00', 'magasin.nom': 'Magasin Exemple 01', numero_ticket: '0325', 'articles.libelle': 'LAIT DEMI ECREME UHT 1L', 'articles.montant': '1.98' });
		expect(table.columns).not.toContain('export.account');
	});

	it('refuses empty, broken and oversized files', () => {
		expect(() => readPortableFile('   ')).toThrow(PortabilityError);
		expect(() => readPortableFile('{"a":', 'x.json')).toThrow(/unreadable/);
		expect(() => readPortableFile('one column only\nx')).toThrow(/unreadable/);
		expect(() => readPortableFile('x'.repeat(8 * 1024 * 1024 + 1))).toThrow(/too_large/);
		expect(() => readPortableFile('{"tickets": []}')).toThrow(/empty/);
	});
});

describe('values', () => {
	it('reads amounts in Polish, French, German and English notation', () => {
		expect(parseAmount('1 234,56 zł')).toBe(1234.56);
		expect(parseAmount('1.234,56 €')).toBe(1234.56);
		expect(parseAmount('1,234.56')).toBe(1234.56);
		expect(parseAmount('€3,49')).toBe(3.49);
		expect(parseAmount('-0,50')).toBe(-0.5);
		expect(parseAmount('—')).toBeNull();
	});

	it('reads quantities with units', () => {
		expect(parseQuantity('0,456 kg')).toEqual({ quantity: 0.456, unit: 'kg' });
		expect(parseQuantity('3 szt.')).toEqual({ quantity: 3, unit: 'szt' });
		expect(parseQuantity('')).toEqual({ quantity: 1, unit: null });
		expect(parseQuantity('0')).toBeNull();
		expect(parseQuantity('dużo')).toBeNull();
	});

	it('reads ISO and day-first dates, with and without a time', () => {
		expect(parseDateTime('2026-12-05T18:07:00')).toEqual({ date: '2026-12-05', time: '18:07' });
		expect(parseDateTime('18.12.2026', '19:22')).toEqual({ date: '2026-12-18', time: '19:22' });
		expect(parseDateTime('05/12/26 08h05')).toEqual({ date: '2026-12-05', time: '08:05' });
		expect(parseDateTime('2026-12-18')).toEqual({ date: '2026-12-18', time: '' });
		expect(parseDateTime('31.02.2026')).toBeNull();
		expect(parseDateTime('12/31/2026')).toBeNull();
	});
});

describe('column mapping', () => {
	it('guesses Polish headers, with the store name not taken for the product name', () => {
		const table = readPortableFile(fixture('portability-export.csv'));
		expect(guessMapping(table.columns)).toEqual({
			date: 'Data zakupu', time: 'Godzina', store: 'Nazwa sklepu', receiptNumber: 'Numer paragonu', name: 'Nazwa produktu', quantity: 'Ilość',
			unitPrice: 'Cena jednostkowa', lineTotal: 'Wartość', discount: 'Wartość rabatu', currency: 'Waluta', unit: '', barcode: 'EAN'
		});
	});

	it('guesses French nested JSON keys', () => {
		const table = readPortableFile(fixture('portability-export.json'));
		expect(guessMapping(table.columns)).toMatchObject({
			date: 'date', store: 'magasin.nom', receiptNumber: 'numero_ticket', name: 'articles.libelle', quantity: 'articles.quantite',
			unitPrice: 'articles.prix_unitaire', lineTotal: 'articles.montant', discount: 'articles.remise', currency: 'devise', barcode: 'articles.ean'
		});
	});

	it('guesses German and English headers', () => {
		expect(guessMapping(['Datum', 'Uhrzeit', 'Filiale', 'Bonnummer', 'Artikel', 'Menge', 'Einzelpreis', 'Betrag', 'Rabatt'])).toMatchObject({
			date: 'Datum', time: 'Uhrzeit', store: 'Filiale', receiptNumber: 'Bonnummer', name: 'Artikel', quantity: 'Menge', unitPrice: 'Einzelpreis', lineTotal: 'Betrag', discount: 'Rabatt'
		});
		expect(guessMapping(['Purchase date', 'Store', 'Receipt number', 'Product name', 'Qty', 'Unit price', 'Amount'])).toMatchObject({
			date: 'Purchase date', store: 'Store', receiptNumber: 'Receipt number', name: 'Product name', quantity: 'Qty', unitPrice: 'Unit price', lineTotal: 'Amount'
		});
	});

	it('names what is still missing', () => {
		expect(missingFields(emptyMapping())).toEqual(['date', 'name', 'lineTotal']);
		expect(missingFields({ ...emptyMapping(), date: 'd', name: 'n', unitPrice: 'p' })).toEqual([]);
	});
});

describe('preview before saving', () => {
	it('groups lines into receipts, applies discounts and lists the skipped rows with reasons', () => {
		const table = readPortableFile(fixture('portability-export.csv'));
		const preview = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'PLN' });
		expect(preview.receipts.map(receipt => [receipt.date, receipt.time, receipt.storeName, receipt.receiptNumber, receipt.currency, receipt.total, receipt.items.length])).toEqual([
			['2026-12-18', '19:22', 'Sklep Przykładowy 001', '0001/2026', 'PLN', 15.57, 3],
			['2026-12-20', '08:05', 'Sklep Przykładowy 002', '0002/2026', 'PLN', 7.99, 1]
		]);
		expect(preview.receipts[0].items).toEqual([
			{ name: 'MLEKO 3,2% 1L', quantity: 2, price: 6.98, discount: 0, unit: null, barcode: '5900000000015' },
			{ name: 'CHLEB ŻYTNI "WIEJSKI"', quantity: 1, price: 4.99, discount: 0.5, unit: null, barcode: null },
			{ name: 'POMIDORY LUZ', quantity: 0.456, price: 4.1, discount: 0, unit: 'kg', barcode: null }
		]);
		expect(preview.skipped).toEqual([{ row: 5, reason: 'name' }, { row: 6, reason: 'date' }, { row: 7, reason: 'currency' }]);
		expect(preview.itemCount).toBe(4);
	});

	it('uses the unit price times the quantity when no line value is mapped', () => {
		const table = readPortableFile(fixture('portability-export.csv'));
		const preview = buildPreview(table, { ...guessMapping(table.columns), lineTotal: '' }, { fallbackCurrency: 'PLN' });
		expect(preview.receipts[0].items.map(item => item.price)).toEqual([6.98, 4.99, 4.1]);
	});

	it('reads the JSON export in euros and flags receipts that are already saved', () => {
		const table = readPortableFile(fixture('portability-export.json'));
		const stored = [{ id: 'saved', storeName: 'magasin exemple 01', purchasedAt: new Date('2026-12-05T09:00').getTime(), total: 4.72, currency: 'EUR', receiptNumber: '325' }];
		const preview = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'PLN', stored });
		expect(preview.receipts.map(receipt => [receipt.receiptNumber, receipt.currency, receipt.total, receipt.duplicateOf])).toEqual([
			['0325', 'EUR', 4.72, 'saved'], ['1188', 'EUR', 1.11, null]
		]);
		expect(preview.receipts[1].items[0]).toMatchObject({ quantity: 0.742, unit: 'kg', price: 1.11 });
		expect(preview.skipped).toEqual([]);
	});

	it('does not import a receipt with more lines than the API accepts', () => {
		const lines = Array.from({ length: 101 }, (_, index) => `2026-12-01;A;1;P${index};1,00`).join('\n');
		const table = readPortableFile(`date;store;receipt;name;amount\n${lines}`);
		const preview = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'EUR' });
		expect(preview.receipts).toEqual([]);
		expect(preview.skipped).toHaveLength(101);
		expect(preview.skipped[0].reason).toBe('too_many_items');
	});
});

describe('saving', () => {
	it('builds an API payload with a stable request id per receipt', async () => {
		const table = readPortableFile(fixture('portability-export.csv'));
		const [first, second] = buildPreview(table, guessMapping(table.columns), { fallbackCurrency: 'PLN' }).receipts;
		const payload = await portablePayload(first);
		expect(payload).toMatchObject({ source: 'import', storeName: 'Sklep Przykładowy 001', receiptNumber: '0001/2026', currency: 'PLN', purchasedAt: new Date('2026-12-18T19:22').getTime() });
		expect(payload.items[1]).toEqual({ name: 'CHLEB ŻYTNI "WIEJSKI"', quantity: 1, price: 4.99, discount: 0.5, unit: null, barcode: null });
		expect(payload.clientRequestId).toMatch(/^import:[0-9a-f]{40}$/);
		expect(await importRequestId(first)).toBe(payload.clientRequestId);
		expect(await importRequestId(second)).not.toBe(payload.clientRequestId);
	});
});
