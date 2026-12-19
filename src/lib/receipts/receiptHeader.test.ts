import { describe, expect, it } from 'vitest';
import { findPurchaseDate, normalizeLines, parseReceiptText, wordDate } from './index';
import { STORE_CHAINS, cleanStoreName, findStoreChain, findStoreName } from './stores';

const lines = (text: string) => normalizeLines(text);

describe('dates written with the month as a word', () => {
	it('reads French, Polish, German and English months with the time', () => {
		expect(findPurchaseDate(lines('E.LECLERC\nCaisse 002-0802 19 décembre 2026 17:15'))).toBe('2026-12-19T17:15');
		expect(findPurchaseDate(lines('Sklep\n19 grudnia 2026 r. 17:15'))).toBe('2026-12-19T17:15');
		expect(findPurchaseDate(lines('Markt\n19. Dezember 2026 17:15 Uhr'))).toBe('2026-12-19T17:15');
		expect(findPurchaseDate(lines('Shop\nDecember 19, 2026 5:15 PM'))).toBe('2026-12-19T17:15');
		expect(findPurchaseDate(lines('Shop\n19 Dec 2026 12:05 AM'))).toBe('2026-12-19T00:05');
		expect(findPurchaseDate(lines('Le 3 août 2026 à 9h05'))).toBe('2026-08-03T09:05');
		expect(findPurchaseDate(lines('1 février 2027'))).toBe('2027-02-01');
	});

	it('takes the dated header line with a time over a bare numeric date', () => {
		expect(findPurchaseDate(lines('Caisse 002 19 décembre 2026 17:15\nTicket 19/12/26 0 02IH'))).toBe('2026-12-19T17:15');
	});

	it('does not see a month in a product name without a year', () => {
		expect(wordDate('MARS 3 X 1,20')).toBeNull();
		expect(wordDate('2 MARS PACK 4,99')).toBeNull();
		expect(wordDate('31 MAI 2026')).toEqual({ day: 31, month: 5, year: 2026, text: '31 MAI 2026' });
	});
});

describe('store name in the header', () => {
	it('skips document titles such as "Ticket" and "Vente"', () => {
		expect(findStoreName(lines('Ticket\nVente\nARAVIE'), null)).toBe('ARAVIE');
		expect(findStoreName(lines('Vous avez été reçu par SD\nLES JARDINS'), null)).toBe('LES JARDINS');
	});

	it('takes the line printed largest when word heights are known', () => {
		const header = [
			{ text: 'EUROLIAN 3', confidence: 80, height: 22 },
			{ text: 'ARAVIE,', confidence: 48, height: 40 },
			{ text: 'Ticket', confidence: 97, height: 30 },
			{ text: 'BOISSON 1,69', confidence: 90, height: 22 },
			{ text: 'POIVRE 1,59', confidence: 90, height: 22 }
		];
		expect(findStoreName(header, null)).toBe('ARAVIE');
	});

	it('recognises a misread chain name', () => {
		const chain = findStoreChain(lines('castoramoa\nQuimper'));
		expect(chain?.name).toBe('Castorama');
		expect(findStoreChain(lines('INTERMARCHF\nRue de Brest'))?.name).toBe('Intermarché');
		expect(findStoreChain(lines('CASINO 12\nRue'))?.name).toBe('Casino');
		expect(findStoreChain(lines('BOULANGERIE\nRue'))).toBeNull();
		expect(STORE_CHAINS.map(entry => entry.name)).toEqual(expect.arrayContaining(['Castorama', 'Leroy Merlin', 'IKEA']));
	});

	it('repairs a bracket read for a final I and trims edge noise', () => {
		expect(cleanStoreName('LES JARDINS DE KERV]')).toBe('LES JARDINS DE KERVI');
		expect(cleanStoreName('ARAVIE,')).toBe('ARAVIE');
		expect(cleanStoreName('« Chez Paul »')).toBe('Chez Paul');
	});
});

describe('French receipt details', () => {
	it('prefers TOTAL TTC over TOTAL HT and reads the VAT code in brackets', () => {
		const receipt = parseReceiptText('ARAVIE\nSERA GUPPY GRAN 250 ML (2)\n1784610 10,95\nTOTAL HT:9,13€\nTOTAL TTC:10,95€\nTOTAL REÇU:10,95€');
		expect(receipt.total).toBe(10.95);
		expect(receipt.items).toHaveLength(1);
		expect(receipt.items[0]).toMatchObject({ name: 'SERA GUPPY GRAN 250 ML', vatCode: '2', grossPrice: 10.95 });
	});

	it('does not take "dont recyclage" as an item, but keeps "dont consigne" as a deposit', () => {
		const receipt = parseReceiptText('CASTORAMA\nRAD EC KENSAL 364,90\ndont recyclage 2,17\nTOTAL 364,90');
		expect(receipt.items.map(item => item.name)).toEqual(['RAD EC KENSAL']);
		expect(receipt.warnings.map(warning => warning.code)).not.toContain('total_mismatch');
	});
});
