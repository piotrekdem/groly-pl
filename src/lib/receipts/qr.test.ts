import { afterEach, describe, expect, it, vi } from 'vitest';
import { isValidGtin, normalizeNip, parsePolishFiscalQr, parseReceiptQr, receiptIdentifiers, storeFromLink } from './qr';
import { extractBarcode } from '#lib/server/receiptMatching';

// Synthetic payloads: the seller NIP 526-104-08-28 has a valid check digit.
const NIP = '5261040828';

afterEach(() => vi.restoreAllMocks());

describe('Polish fiscal receipt QR payloads', () => {
	it('reads a labelled payload', () => {
		expect(parseReceiptQr('NIP=5261040828;NUK=ABC 12345678;DATA=2026-12-18 17:45;NR=1234;BRUTTO=35,45;PTU=4,12;PLATNOSC=karta')).toEqual({
			kind: 'pl_fiscal', country: 'PL', currency: 'PLN', nip: NIP, nipValid: true, cashRegisterId: 'ABC 12345678',
			receiptNumber: '1234', purchasedAt: '2026-12-18T17:45', total: 35.45, taxTotal: 4.12, payments: ['karta']
		});
	});

	it('reads labels with Polish letters, colons, newlines and a formatted NIP', () => {
		const payload = 'NIP: PL 526-104-08-28\nNr unikatowy: BEA 1234567890\nData sprzedaży: 18.12.2026 09:05\nNr paragonu: 77/2026\nSuma brutto: 1 234,56 PLN\nPTU: 98,76\nPłatność: gotówka, karta';
		expect(parseReceiptQr(payload)).toMatchObject({
			kind: 'pl_fiscal', nip: NIP, cashRegisterId: 'BEA 1234567890', purchasedAt: '2026-12-18T09:05',
			receiptNumber: '77/2026', total: 1234.56, taxTotal: 98.76, payments: ['gotówka', 'karta']
		});
	});

	it('reads plain separated fields by their shape (total before tax)', () => {
		expect(parseReceiptQr('5261040828|BEA1234567890|202612181745|00123|35.45|4.12|GOTOWKA')).toMatchObject({
			kind: 'pl_fiscal', nip: NIP, cashRegisterId: 'BEA1234567890', purchasedAt: '2026-12-18T17:45',
			receiptNumber: '00123', total: 35.45, taxTotal: 4.12, payments: ['gotowka']
		});
		expect(parsePolishFiscalQr('PL5261040828;20261218;12,00')).toMatchObject({ purchasedAt: '2026-12-18', total: 12, taxTotal: null, cashRegisterId: null });
	});

	it('never rejects a payload for a wrong, unreadable or missing NIP', () => {
		expect(parseReceiptQr('NIP=5261040829;NUK=ABC 12345678;BRUTTO=35,45')).toMatchObject({ kind: 'pl_fiscal', nip: '5261040829', nipValid: false, total: 35.45 });
		expect(parseReceiptQr('NIP=52610;NUK=ABC 12345678;DATA=2026-12-18')).toMatchObject({ kind: 'pl_fiscal', nip: null, nipValid: false, purchasedAt: '2026-12-18' });
		expect(parseReceiptQr('NUK=ABC 12345678;BRUTTO=35,45;PTU=4,12')).toMatchObject({ kind: 'pl_fiscal', nip: null, total: 35.45 });
		expect(parseReceiptQr('NIP=5261040828;BRUTTO=35,45;PTU=4,12')).toMatchObject({ kind: 'pl_fiscal', nip: NIP, cashRegisterId: null });
	});

	it('needs at least two receipt fields, one of them the NIP or the register number', () => {
		expect(parseReceiptQr('BRUTTO=35,45;PTU=4,12;DATA=2026-12-18').kind).toBe('unknown');
		expect(parseReceiptQr('NUK=ABC 12345678;FOO=1;BAR=2').kind).toBe('unknown');
		expect(parsePolishFiscalQr('NIP=5261040828;NUK=ABC 12345678;DATA=2026-02-30')).toMatchObject({ purchasedAt: null });
		expect(parsePolishFiscalQr('NIP=5261040828;NUK=ABC 12345678;BRUTTO=4,00;PTU=9,00')).toMatchObject({ total: 4, taxTotal: null });
		expect(parseReceiptQr('').kind).toBe('unknown');
	});

	it('validates NIP check digits', () => {
		expect(normalizeNip('526-104-08-28')).toBe(NIP);
		expect(normalizeNip('PL5261040828')).toBe(NIP);
		expect(normalizeNip('5261040829')).toBeNull();
		expect(normalizeNip('52610408')).toBeNull();
	});
});

describe('store links in QR codes (never opened)', () => {
	it('recognises a chain from the host only and keeps no path', () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const result = parseReceiptQr('https://mon.e.leclerc/ticket/9f8e7d6c5b4a?token=5901234123457');
		expect(result).toEqual({ kind: 'store_link', host: 'mon.e.leclerc', storeChain: 'E.Leclerc', country: 'FR' });
		expect(JSON.stringify(result)).not.toContain('9f8e7d6c5b4a');
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('maps chain domains to their country and falls back to the TLD', () => {
		expect(storeFromLink('https://www.lidl.pl/paragon/123')).toMatchObject({ storeChain: 'Lidl', country: 'PL' });
		expect(storeFromLink('https://ticket.carrefour.fr/x')).toMatchObject({ storeChain: 'Carrefour', country: 'FR' });
		expect(storeFromLink('http://www.biedronka.pl')).toMatchObject({ storeChain: 'Biedronka', country: 'PL' });
		expect(storeFromLink('https://boulangerie-exemple.fr/r/1')).toEqual({ kind: 'store_link', host: 'boulangerie-exemple.fr', storeChain: null, country: 'FR' });
	});

	it('does not trust look-alike hosts or other schemes', () => {
		expect(storeFromLink('https://mon.e.leclerc.example.com/t')).toMatchObject({ storeChain: null, country: null });
		expect(storeFromLink('https://notlidl.pl/t')).toMatchObject({ storeChain: null, country: 'PL' });
		expect(parseReceiptQr('javascript:alert(1)').kind).toBe('unknown');
		expect(parseReceiptQr('ftp://lidl.pl/x').kind).toBe('unknown');
		expect(storeFromLink('https://')).toBeNull();
	});
});

describe('product EAN versus receipt identifiers', () => {
	it('accepts only a bare code with a valid check digit as a product EAN', () => {
		expect(parseReceiptQr('5901234123457')).toEqual({ kind: 'product_ean', barcode: '5901234123457' });
		expect(parseReceiptQr(' 96385074 ')).toEqual({ kind: 'product_ean', barcode: '96385074' });
		expect(parseReceiptQr('5901234123458').kind).toBe('unknown');
		expect(parseReceiptQr('20261218174512345678').kind).toBe('unknown');
		expect(parseReceiptQr('https://lidl.pl/5901234123457').kind).toBe('store_link');
		expect(isValidGtin('590123412345')).toBe(false);
	});

	it('collects transaction, terminal and link numbers from receipt lines', () => {
		const ids = receiptIdentifiers([
			{ text: 'NR TRANSAKCJI: 5901234123457' },
			{ text: 'TERMINAL 12345678 AUTOR. 99887766' },
			{ text: '00012345678901234567' },
			{ text: 'https://e-paragon.example.pl/96385074' },
			{ text: 'MLEKO 4006381333931 3,49C' }
		]);
		expect([...ids].sort()).toEqual(['00012345678901234567', '12345678', '5901234123457', '96385074', '99887766']);
	});

	it('never reads a receipt identifier, a link or a bad check digit as an item EAN', () => {
		const ids = receiptIdentifiers([{ text: 'TRANS. 5901234123457' }]);
		expect(extractBarcode('MLEKO 5901234123457 3,49C', ids)).toEqual({ name: 'MLEKO 5901234123457 3,49C', barcode: null });
		expect(extractBarcode('MLEKO 5901234123457 3,49C')).toEqual({ name: 'MLEKO 3,49C', barcode: '5901234123457' });
		expect(extractBarcode('MLEKO 5901234123458 3,49C').barcode).toBeNull();
		expect(extractBarcode('www.sklep.pl/5901234123457').barcode).toBeNull();
		expect(extractBarcode('NR 202612181745123 4,99').barcode).toBeNull();
	});
});
