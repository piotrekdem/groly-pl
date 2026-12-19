import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findReceiptNumber, normalizeLines, parseReceiptText, type ParsedReceipt, type ReceiptTextLine } from './index';
import { receiptIdentifiers } from './qr';
import { extractBarcode } from '#lib/server/receiptMatching';

// Real receipts sent by the user, read by the local Tesseract 5 (photos scaled to
// 2000 px, greyscale, --oem 1 --psm 4). Only the anonymised text lines are kept:
// tax ids, phone numbers and card numbers are replaced by [ANON].
const real = (name: string): ReceiptTextLine[] => JSON.parse(readFileSync(new URL(`./fixtures/real-${name}.json`, import.meta.url), 'utf8'));
const names = (receipt: ParsedReceipt) => receipt.items.map(item => item.name);
const codes = (receipt: ParsedReceipt) => receipt.warnings.map(warning => warning.code);

describe('real receipts (anonymised Tesseract output)', () => {
	it('keeps no tax ids, phone or card numbers in the fixtures', () => {
		const files = readdirSync(new URL('./fixtures/', import.meta.url)).filter(file => file.startsWith('real-'));
		expect(files).toHaveLength(7);
		for (const file of files) {
			const text = readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8');
			expect(text, file).not.toMatch(/\d{3}-\d{2}-\d{2}-\d{3}/u);
			expect(text, file).not.toMatch(/(?<!\d)0\d[ .]\d{2}[ .]\d{2}[ .]\d{2}[ .]\d{2}(?!\d)/u);
			expect(text, file).not.toMatch(/\d{14}/u);
			expect(text, file).not.toMatch(/\b(?:NIP|SIRET|TVA|IVA|tel|TEL)\b\s*[:.”]?\s*\d[\d .-]{7,}/u);
		}
	});

	it('Action (NL): article numbers, "= 2 x 1.79" lines and continuation lines', () => {
		const receipt = parseReceiptText(real('action'));
		expect(receipt).toMatchObject({ storeName: 'Action', country: 'NL', currency: 'EUR', total: 33.55 });
		expect(receipt.items).toHaveLength(8);
		expect(receipt.items[0]).toMatchObject({ name: 'acidas douchegel 3inl 260ml dynamic', quantity: 2, unitPrice: 1.79, grossPrice: 3.58 });
		expect(names(receipt).every(name => !/^\d/u.test(name))).toBe(true);
		expect(receipt.items.filter(item => item.quantity === 2)).toHaveLength(6);
		// "3.16 ES": noise after the amount is tolerated and flagged.
		expect(receipt.items[4]).toMatchObject({ grossPrice: 3.16, lowConfidence: true });
		expect(codes(receipt)).toEqual(expect.arrayContaining(['total_mismatch', 'low_confidence']));
	});

	it('Intermarché (FR): "MONTANT DU", loyalty card and security number are no items', () => {
		const receipt = parseReceiptText(real('intermarche-fr-1'));
		expect(receipt).toMatchObject({ storeChain: 'Intermarché', country: 'FR', currency: 'EUR', total: 29.84 });
		expect(names(receipt)).toEqual(['COCA ZERO PET 1L', 'MENETOU SALON JACQUE', 'CROKY EXPLO SALT & P', 'PAQUITO MENDIANT S/R', 'RAISIN BLANC S/P RAY', 'KIWI RAVIER 6PC']);
		// OCR read 13.90 as 13.96: the preview shows the difference.
		expect(receipt.warnings).toContainEqual({ code: 'total_mismatch', total: 29.84, itemsTotal: 29.9, difference: -0.06 });
	});

	it('Carrefour Market (FR): leading tax codes, subtotals by family, cash and change', () => {
		const receipt = parseReceiptText(real('carrefour-market'));
		expect(receipt).toMatchObject({ storeChain: 'Carrefour', country: 'FR', currency: 'EUR', purchasedAt: '2017-02-01T16:55', itemsTotal: 20.01 });
		expect(receipt.items).toHaveLength(7);
		expect(names(receipt)).toEqual(expect.arrayContaining(['4006 MALTESERS POC', 'COCA COLA BI6xX33CL', 'KINDER BUEND T10X2', '1KG POT NUTELLA']));
		expect(names(receipt).join(' ')).not.toMatch(/Alimentaire|Esp|RENDRE|TVA|EUR/iu);
	});

	it('Intermarché (BE): transaction number, noisy edge and an unreadable store name', () => {
		const receipt = parseReceiptText(real('intermarche-be'));
		expect(receipt).toMatchObject({ receiptNumber: '0106', total: 3.67, currency: 'EUR' });
		expect(receipt.items.length).toBeGreaterThanOrEqual(3);
		expect(receipt.items.every(item => item.lowConfidence)).toBe(true);
		expect(codes(receipt)).toContain('low_confidence');
	});

	it('Intermarché (FR): "2EME A -60%" discount, VAT letters read as "À", loyalty lines', () => {
		const receipt = parseReceiptText(real('intermarche-fr-2'));
		expect(receipt.items).toHaveLength(12);
		expect(receipt.itemsTotal).toBe(32.43);
		const discounted = receipt.items.filter(item => item.discount > 0);
		expect(discounted).toHaveLength(1);
		expect(discounted[0]).toMatchObject({ discount: 1.61, name: expect.stringMatching(/^NAT\.V PROTEIN/u) });
		expect(receipt.items.filter(item => item.vatCode === 'A').length).toBeGreaterThanOrEqual(8);
		expect(names(receipt).join(' ')).not.toMatch(/Vign|SIRET|tel|COUPON|ESPECES|AVENUE/iu);
	});

	it('Biedronka (PL): fiscal layout, VAT letters, receipt number and a misread total', () => {
		const receipt = parseReceiptText(real('biedronka'));
		expect(receipt).toMatchObject({ storeName: 'Biedronka', country: 'PL', language: 'pl', currency: 'PLN', purchasedAt: '2021-11-16T14:22', receiptNumber: '3460', total: 36.4 });
		expect(receipt.items).toHaveLength(9);
		expect(receipt.items[0]).toMatchObject({ name: 'Ser ż. Świat. 300g', quantity: 1, unitPrice: 6.49, price: 6.49, vatCode: 'C' });
		expect(receipt.items.map(item => item.vatCode)).toEqual(['C', 'C', 'C', 'B', 'A', 'C', 'C', 'C', null]);
		expect(codes(receipt)).toContain('total_mismatch');
	});

	it('Lidl (FR), a blurred photo: still a draft, never an error', () => {
		const receipt = parseReceiptText(real('lidl-fr'));
		expect(receipt).toMatchObject({ country: 'FR', currency: 'EUR' });
		expect(codes(receipt)).toEqual(expect.arrayContaining(['total_missing', 'low_confidence']));
	});
});

const GERMAN = `REWE Markt GmbH
Hauptstr. 12, 10115 Berlin
UID Nr.: DE123456789
EUR
MILCH 3,5% 1L 1,19 B
BUTTER 250G 2,29 B
RABATT BUTTER -0,30 B
COLA 1,5L 1,49 A
Pfand 0,25 A
BANANEN
1,234 kg x 1,99 EUR/kg 2,46 B
BRÖTCHEN
4 x 0,35 1,40 B
--------------------------------
SUMME EUR 8,78
Geg. BAR EUR 10,00
Rückgeld BAR EUR 1,22
Steuer % Netto Steuer Brutto
A= 19,0% 1,46 0,28 1,74
B= 7,0% 6,58 0,46 7,04
TSE-Signatur: 0Ab3Xy==
Beleg-Nr. 4711
18.12.2026 19:22
Vielen Dank für Ihren Einkauf`;

const ENGLISH = `TESCO
Express
VAT No. GB 123 4567 89
SEMI SKIMMED MILK 2PT £1.25
BREAD WHITE 800G £1.10
BANANAS LOOSE
0.850 kg @ £0.94/kg £0.80
COKE 330ML 3 @ £0.65 £1.95
DISCOUNT COKE -£0.45
>> HOUSEHOLD
WASHING UP LIQUID £1.00
SUBTOTAL £6.10
SAVINGS -£0.45
TOTAL £5.65
CASH £10.00
CHANGE £4.35
CARD PAYMENT CONTACTLESS
TRANS 5901234123457
Receipt # 0042-1187
18/12/2026 19:22
THANK YOU FOR SHOPPING`;

describe('synthetic German receipt', () => {
	it('reads SUMME EUR, MwSt table, Pfand, RABATT, weighed and quantity lines', () => {
		const receipt = parseReceiptText(GERMAN);
		expect(receipt).toMatchObject({
			country: 'DE', language: 'de', currency: 'EUR', storeChain: 'REWE', purchasedAt: '2026-12-18T19:22',
			// Pfand is a deposit: part of the total, never a product (packet 4.1).
			receiptNumber: '4711', total: 8.78, itemsTotal: 8.53, deposit: 0.25, warnings: []
		});
		expect(receipt.items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.grossPrice, item.discount, item.price, item.vatCode])).toEqual([
			['MILCH 3,5% 1L', 1, null, 1.19, 1.19, 0, 1.19, 'B'],
			['BUTTER 250G', 1, null, 2.29, 2.29, 0.3, 1.99, 'B'],
			['COLA 1,5L', 1, null, 1.49, 1.49, 0, 1.49, 'A'],
			['BANANEN', 1.234, 'kg', 1.99, 2.46, 0, 2.46, 'B'],
			['BRÖTCHEN', 4, null, 0.35, 1.4, 0, 1.4, 'B']
		]);
	});
});

describe('synthetic English receipt', () => {
	it('reads £ amounts, SUBTOTAL, DISCOUNT, CASH and CHANGE', () => {
		const receipt = parseReceiptText(ENGLISH);
		expect(receipt).toMatchObject({
			country: 'GB', language: 'en', currency: 'GBP', storeChain: 'Tesco', purchasedAt: '2026-12-18T19:22',
			receiptNumber: '0042-1187', total: 5.65, itemsTotal: 5.65, warnings: []
		});
		expect(receipt.items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.price])).toEqual([
			['SEMI SKIMMED MILK 2PT', 1, null, 1.25, 1.25],
			['BREAD WHITE 800G', 1, null, 1.1, 1.1],
			['BANANAS LOOSE', 0.85, 'kg', 0.94, 0.8],
			['COKE 330ML', 3, null, 0.65, 1.5],
			['WASHING UP LIQUID', 1, null, 1, 1]
		]);
	});

	it('never takes the transaction code or the receipt number for a product EAN', () => {
		const lines = normalizeLines(ENGLISH);
		const ids = receiptIdentifiers(lines);
		expect(ids.has('5901234123457')).toBe(true);
		expect(extractBarcode('TRANS 5901234123457', ids).barcode).toBeNull();
		expect(findReceiptNumber(normalizeLines('TICKET CLIENT\nTicket 0042 Caisse 012'))).toBe('0042');
		expect(findReceiptNumber(normalizeLines('100004836346006850470'))).toBe('100004836346006850470');
	});
});

describe('discount section, department headers and the general fallback', () => {
	it('matches a "BONS DE REDUCTION" section to the item it names', () => {
		const receipt = parseReceiptText(`E.LECLERC
>> EPICERIE
CAFE MOULU 250G 3,49 €
BISCUITS 2,10 €
SOUS-TOTAL 5,59 €
>> FRAIS
YAOURT NATURE X8 2,30 €
SOUS-TOTAL 2,30 €
TOTAL 7,89 €
BONS DE REDUCTION
Bon immediat CAFE -0,50
Total Bon immediat -0,50
RESTE A PAYER 7,39 €
CARTE BANCAIRE 7,39 €
TICKET CLIENT
Ticket 0042 Caisse 012
18/12/2026 19:22`);
		expect(receipt).toMatchObject({ storeChain: 'E.Leclerc', country: 'FR', total: 7.39, itemsTotal: 7.39, receiptNumber: '0042', warnings: [] });
		expect(receipt.items.map(item => [item.name, item.discount, item.price])).toEqual([
			['CAFE MOULU 250G', 0.5, 2.99], ['BISCUITS', 0, 2.1], ['YAOURT NATURE X8', 0, 2.3]
		]);
	});

	it('applies only the part of a section total not already taken under the items', () => {
		const receipt = parseReceiptText('INTERMARCHE\nCAROTTES 1KG 1,89 EUR\nCAROTTES 1KG 1,89 EUR\nCAROTTES PROMO -1,60\nOIGNONS 1,69 EUR\nMONTANT DU 3,67 EUR\nREMISES IMMEDIATES 1 -1,80 EUR');
		expect(receipt.items.map(item => item.price)).toEqual([1.89, 0.09, 1.69]);
		expect(receipt).toMatchObject({ total: 3.67, itemsTotal: 3.67, warnings: [{ code: 'date_missing' }] });
	});

	it('reads any receipt without known chain, country or currency, and keeps it', () => {
		const receipt = parseReceiptText('CORNER SHOP 24\nRICE 1KG 2.50\nNOODLES 1.00 X\nTOTAL 3.50');
		expect(receipt).toMatchObject({ country: null, currency: null, storeName: 'CORNER SHOP 24', total: 3.5, itemsTotal: 3.5 });
		expect(codes(receipt)).toEqual(['country_unknown', 'date_missing']);
		expect(parseReceiptText('DINER\nBURGER $9.50\nTOTAL $9.50')).toMatchObject({ currency: 'USD', country: 'US', itemsTotal: 9.5 });
	});

	it('treats tax ids only as a hint: a wrong or unreadable one changes nothing else', () => {
		const ok = parseReceiptText('PARAGON FISKALNY\nMLEKO 3,49C\nSUMA PLN 3,49');
		const garbled = parseReceiptText('NIP 7?9-1O-11-3Z7\nPARAGON FISKALNY\nMLEKO 3,49C\nSUMA PLN 3,49');
		expect(garbled).toMatchObject({ country: 'PL', total: 3.49, itemsTotal: 3.49 });
		expect(garbled.items.map(item => [item.name, item.price])).toEqual(ok.items.map(item => [item.name, item.price]));
	});

	it('skips loyalty, app banners and terminal records in all languages', () => {
		const receipt = parseReceiptText(`MLEKO 3,49
Punkty: 12,00
Lidl Plus App 1,00
PAYBACK Punkte 2,00
EC-Karte 3,49
TOTAL 3,49`);
		expect(names(receipt)).toEqual(['MLEKO']);
	});
});
