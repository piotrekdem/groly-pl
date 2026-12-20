import { describe, expect, it } from 'vitest';
import { exifOrientation, jpegSize, orientationTransform, rowCrop, targetSize, toGrayscale } from './imagePrep';
import {
	NEW_PRODUCT, editableFromScan, editableTotal, totalDiffers, emptyLine, lineProblems, linePaid, newClientRequestId, parseDecimal, receiptNumberKey, savePayload, similarReceipts, duplicateFields, sameSavedReceipt,
	type ScanResponse
} from './scanDraft';
import { parseReceiptQr } from './qr';
import { CLIENT_REQUEST_ID_PATTERN, validateReceiptBody } from '#lib/server/shoppingReceipts';

/** Minimal JPEG header: SOI, APP1 Exif with one orientation entry, SOF0 with the size. */
function jpeg(orientation: number | null, width = 4000, height = 3000, little = false): ArrayBuffer {
	const bytes: number[] = [0xff, 0xd8];
	if (orientation !== null) {
		const u16 = (value: number) => little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
		const u32 = (value: number) => little ? [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24] : [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
		const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
		const segment = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
		bytes.push(0xff, 0xe1, ...[(segment.length + 2) >> 8, (segment.length + 2) & 0xff], ...segment);
	}
	bytes.push(0xff, 0xc0, 0, 17, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
	bytes.push(0xff, 0xda, 0, 2);
	return new Uint8Array(bytes).buffer;
}

describe('image preparation (pure parts)', () => {
	it('reads the EXIF orientation in both byte orders and defaults to 1', () => {
		expect(exifOrientation(jpeg(6))).toBe(6);
		expect(exifOrientation(jpeg(8, 4000, 3000, true))).toBe(8);
		expect(exifOrientation(jpeg(null))).toBe(1);
		expect(exifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBe(1);
		expect(exifOrientation(jpeg(42))).toBe(1);
	});

	it('cuts a row with half a row around it, inside the picture', () => {
		expect(rowCrop({ top: 100, height: 30 }, 2000)).toEqual({ top: 85, height: 60 });
		expect(rowCrop({ top: 2, height: 10 }, 2000)).toEqual({ top: 0, height: 18 });
		expect(rowCrop({ top: 1990, height: 20 }, 2000)).toEqual({ top: 1980, height: 20 });
	});

	it('reads the stored JPEG size', () => {
		expect(jpegSize(jpeg(6, 4032, 3024))).toEqual({ width: 4032, height: 3024 });
		expect(jpegSize(new Uint8Array([0, 1, 2, 3]).buffer)).toBeNull();
	});

	it('scales the longer side to about 2000 px, small pictures up to 3x, and swaps sides for 5-8', () => {
		expect(targetSize(4000, 3000)).toEqual({ width: 2000, height: 1500 });
		expect(targetSize(4000, 3000, 6)).toEqual({ width: 1500, height: 2000 });
		expect(targetSize(800, 600)).toEqual({ width: 2000, height: 1500 });
		expect(targetSize(342, 636)).toEqual({ width: 1026, height: 1908 });
		// A long, narrow receipt keeps its own size: shrunk to 2000 px its print would be too small.
		expect(targetSize(1084, 3352)).toEqual({ width: 1084, height: 3352 });
		expect(targetSize(1500, 4600)).toEqual({ width: 1200, height: 3680 });
		expect(targetSize(3024, 4032)).toEqual({ width: 1500, height: 2000 });
	});

	it('maps every orientation so that the picture lands inside the canvas', () => {
		const [w, h] = [40, 30];
		for (let orientation = 1; orientation <= 8; orientation++) {
			const [a, b, c, d, e, f] = orientationTransform(orientation, w, h);
			const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
			const [cw, ch] = orientation >= 5 ? [h, w] : [w, h];
			for (const [x, y] of corners) {
				expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(cw);
				expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(ch);
			}
		}
		// Orientation 6 (phone held upright): the top-left pixel goes to the top-right corner.
		const [a, b, c, d, e, f] = orientationTransform(6, w, h);
		expect([a * 0 + c * 0 + e, b * 0 + d * 0 + f]).toEqual([h, 0]);
	});

	it('turns pixels grey and keeps alpha', () => {
		const pixels = new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 10]);
		expect([...toGrayscale(pixels)]).toEqual([76, 76, 76, 255, 29, 29, 29, 10]);
	});
});

const scan: ScanResponse = {
	draft: {
		country: 'PL', language: 'pl', currency: 'PLN', storeName: 'Biedronka', storeChain: 'Biedronka', purchasedAt: '2026-12-18T19:22',
		receiptNumber: '3460', total: 10.48, itemsTotal: 10.48, warnings: [],
		items: [
			{ name: 'MASLO', quantity: 1, unit: null, unitPrice: 7.99, grossPrice: 7.99, discount: 1, price: 6.99, vatCode: 'A', confidence: 90, lines: [1, 2], lowConfidence: false, barcode: null, match: { productId: 'p-butter', productName: 'Masło', via: 'alias' } },
			{ name: 'ZIEMNIAKI', quantity: 1.234, unit: 'kg', unitPrice: 2.83, grossPrice: 3.49, discount: 0, price: 3.49, vatCode: 'C', confidence: 41, lines: [3], lowConfidence: true, barcode: '5901234123457', match: null }
		]
	}
};

describe('scan preview', () => {
	it('builds editable lines with gross price, discount, match and low confidence', () => {
		const receipt = editableFromScan(scan, [], 'EUR');
		expect(receipt).toMatchObject({ storeName: 'Biedronka', date: '2026-12-18', time: '19:22', receiptNumber: '3460', currency: 'PLN', detectedCurrency: 'PLN', source: 'ocr', total: 10.48 });
		expect(receipt.lines.map(line => [line.name, line.quantity, line.unitPrice, line.discount, line.productId, line.matchedVia, line.lowConfidence])).toEqual([
			['MASLO', '1', '7,99', '1,00', 'p-butter', 'alias', false],
			['ZIEMNIAKI', '1,234', '2,83', '0,00', NEW_PRODUCT, null, true]
		]);
		expect(editableTotal(receipt)).toBe(10.48);
	});

	it('counts deposits in the total check, never in a line price', () => {
		const receipt = editableFromScan({ draft: { ...scan.draft, total: 10.98, deposit: 0.5 } }, [], 'EUR');
		expect(receipt.deposit).toBe(0.5);
		expect(editableTotal(receipt)).toBe(10.48);
		expect(totalDiffers(receipt)).toBe(false);
		expect(totalDiffers({ ...receipt, deposit: 0 })).toBe(true);
		expect(editableFromScan(scan, [], 'EUR').deposit).toBe(0);
	});

	it('takes date, number and source qr from a Polish fiscal QR code, and a store from a link', () => {
		const noDate = { draft: { ...scan.draft, purchasedAt: null, receiptNumber: null, storeName: null, currency: null } };
		const fiscal = parseReceiptQr('NIP=5261040828;NUK=ABC 12345678;DATA=2026-12-17 08:05;NR=77;BRUTTO=10,48');
		const receipt = editableFromScan(noDate, [fiscal], 'EUR');
		expect(receipt).toMatchObject({ date: '2026-12-17', time: '08:05', receiptNumber: '77', currency: 'PLN', source: 'qr' });
		const linked = editableFromScan(noDate, [parseReceiptQr('https://mon.e.leclerc/t/abc')], 'EUR');
		expect(linked).toMatchObject({ storeName: 'E.Leclerc', source: 'ocr', currency: 'EUR' });
	});

	it('replaces a misread or future date with today', () => {
		const now = new Date('2026-12-19T11:00');
		expect(editableFromScan({ draft: { ...scan.draft, purchasedAt: '2062-12-18T19:22' } }, [], 'EUR', now)).toMatchObject({ date: '2026-12-19', time: '12:00' });
		expect(editableFromScan({ draft: { ...scan.draft, purchasedAt: '1921-11-16' } }, [], 'EUR', now)).toMatchObject({ date: '2026-12-19' });
		expect(editableFromScan(scan, [], 'EUR', now)).toMatchObject({ date: '2026-12-18', time: '19:22' });
	});

	it('keeps an unknown printed currency as a hint and saves in PLN or EUR', () => {
		const receipt = editableFromScan({ draft: { ...scan.draft, currency: 'GBP' } }, [], 'EUR');
		expect(receipt).toMatchObject({ detectedCurrency: 'GBP', currency: 'EUR' });
	});

	it('validates lines and computes the amount paid', () => {
		const line = { ...emptyLine(), name: 'Kawa', unitPrice: '24,99', discount: '5' };
		expect(lineProblems(line)).toEqual([]);
		expect(linePaid(line)).toBe(19.99);
		expect(lineProblems({ ...line, name: ' ', quantity: '0', discount: '30' })).toEqual(['name', 'quantity', 'discount']);
		expect(lineProblems({ ...line, unitPrice: 'abc' })).toEqual(['price']);
		expect(parseDecimal('1 234,5')).toBe(1234.5);
		expect(parseDecimal('-1')).toBeNull();
	});

	it('builds a save body that the receipts endpoint accepts', () => {
		const receipt = editableFromScan(scan, [], 'EUR');
		const id = newClientRequestId();
		const body = savePayload(receipt, id)!;
		expect(body).toMatchObject({
			clientRequestId: id, source: 'ocr', storeName: 'Biedronka', receiptNumber: '3460', currency: 'PLN',
			items: [
				{ name: 'MASLO', quantity: 1, price: 7.99, discount: 1, unit: null, barcode: null, productId: 'p-butter' },
				{ name: 'ZIEMNIAKI', quantity: 1.234, price: 3.49, discount: 0, unit: 'kg', barcode: '5901234123457' }
			]
		});
		expect(body.items[1]).not.toHaveProperty('productId');
		expect(body.purchasedAt).toBe(new Date('2026-12-18T19:22').getTime());
		const validated = validateReceiptBody(body, body.purchasedAt + 1000);
		expect(validated.ok).toBe(true);
		if (validated.ok) expect(validated.value.lines.map(line => line.price)).toEqual([6.99, 3.49]);
		expect(savePayload({ ...receipt, lines: [] }, id)).toBeNull();
		expect(savePayload({ ...receipt, lines: [{ ...receipt.lines[0], name: '' }] }, id)).toBeNull();
	});

	it('creates one idempotency key per preview, valid for the API', () => {
		const first = newClientRequestId();
		expect(first).toMatch(CLIENT_REQUEST_ID_PATTERN);
		expect(first).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
		expect(newClientRequestId()).not.toBe(first);
		const original = globalThis.crypto.randomUUID;
		try {
			Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
			expect(newClientRequestId()).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/u);
		} finally {
			Object.defineProperty(globalThis.crypto, 'randomUUID', { value: original, configurable: true });
		}
	});

	it('warns about a saved receipt of the same store matching 3 of date, time, count and total, naming the fields', () => {
		// Biedronka, 2026-12-18 19:22, 2 lines (2 pieces), 10,48 PLN, no number on either side here.
		const receipt = { ...editableFromScan(scan, [], 'EUR'), receiptNumber: '' };
		const at = (time: string, day = '2026-12-18') => new Date(`${day}T${time}`).getTime();
		const lines = [{ quantity: 1, unit: null }, { quantity: 1.234, unit: 'kg' }];
		const stored = [
			{ id: 'all-four', storeName: 'BIEDRONKA', purchasedAt: at('19:22'), total: 10.48, currency: 'PLN', itemCount: 2, items: lines },
			{ id: 'time-4-min', storeName: 'Biedronka', purchasedAt: at('19:26'), total: 10.48, currency: 'PLN', itemCount: 5 },
			{ id: 'other-day', storeName: 'Biedronka', purchasedAt: at('19:22', '2026-12-17'), total: 10.48, currency: 'PLN', itemCount: 2 },
			{ id: 'two-only', storeName: 'Biedronka', purchasedAt: at('10:00'), total: 10.48, currency: 'PLN', itemCount: 7 },
			{ id: 'other-store', storeName: 'Lidl', purchasedAt: at('19:22'), total: 10.48, currency: 'PLN', itemCount: 2 }
		];
		const found = similarReceipts(receipt, stored);
		expect(found.map(entry => [entry.id, entry.matched])).toEqual([
			['all-four', ['date', 'time', 'count', 'total']],
			['time-4-min', ['date', 'time', 'total']],
			['other-day', ['time', 'count', 'total']]
		]);
		// Live: an edit of the total in the preview changes the result.
		receipt.total = 12;
		receipt.lines[0].unitPrice = '9,51';
		expect(similarReceipts(receipt, stored).map(entry => entry.id)).toEqual(['all-four']);
	});

	it('counts pieces as well as lines and accepts the printed total or the sum of the lines', () => {
		const receipt = { ...editableFromScan(scan, [], 'EUR'), receiptNumber: '' };
		const at = new Date('2026-12-18T19:22').getTime();
		// 1 line saved (2 pieces of one product) against 2 lines of 1 piece each: the pieces match.
		const byPieces = { id: 'pieces', storeName: 'Biedronka', purchasedAt: at, total: 99, currency: 'PLN', itemCount: 1, items: [{ quantity: 2, unit: null }] };
		expect(duplicateFields(receipt, byPieces)).toEqual(['date', 'time', 'count']);
		expect(duplicateFields(receipt, { ...byPieces, items: [{ quantity: 3, unit: null }] })).toEqual(['date', 'time']);
		// The printed total is 10,48; a saved total of 10,49 is within 0,01.
		expect(duplicateFields(receipt, { id: 'x', storeName: null, purchasedAt: at, total: 10.49, currency: 'PLN' })).toEqual(['date', 'time', 'total']);
		expect(duplicateFields(receipt, { id: 'x', storeName: null, purchasedAt: at, total: 10.48, currency: 'EUR' })).toEqual(['date', 'time']);
	});

	it('looks ±2 days around a date that was not read and ignores a time that was not read', () => {
		const noDate = editableFromScan({ ...scan, draft: { ...scan.draft, purchasedAt: null, receiptNumber: null } }, [], 'EUR', new Date('2026-12-20T09:00'));
		expect([noDate.date, noDate.time, noDate.dateGuessed, noDate.timeGuessed]).toEqual(['2026-12-20', '12:00', true, true]);
		const at = (day: string) => new Date(`${day}T12:01`).getTime();
		const stored = [
			{ id: 'two-days-before', storeName: 'Biedronka', purchasedAt: at('2026-12-18'), total: 10.48, currency: 'PLN', itemCount: 2 },
			{ id: 'three-days-before', storeName: 'Biedronka', purchasedAt: at('2026-12-17'), total: 10.48, currency: 'PLN', itemCount: 2 }
		];
		expect(similarReceipts(noDate, stored).map(entry => [entry.id, entry.matched])).toEqual([['two-days-before', ['date', 'count', 'total']]]);
		// Once the user types the date, only that day counts.
		expect(similarReceipts({ ...noDate, dateGuessed: false }, stored)).toEqual([]);
	});

	it('flags the same receipt number in the same store whatever else differs, and never two different numbers', () => {
		const receipt = editableFromScan(scan, [], 'EUR');
		const at = new Date('2026-12-18T19:22').getTime();
		const stored = [
			{ id: 'same-number', storeName: 'Biedronka', purchasedAt: at - 5 * 86400000, total: 99, currency: 'PLN', receiptNumber: ' 003460 ' },
			{ id: 'other-number', storeName: 'Biedronka', purchasedAt: at, total: 10.48, currency: 'PLN', receiptNumber: '3461', itemCount: 2 },
			{ id: 'same-number-other-store', storeName: 'Lidl', purchasedAt: at, total: 10.48, currency: 'PLN', receiptNumber: '3460' },
			{ id: 'no-number', storeName: 'Biedronka', purchasedAt: at, total: 10.48, currency: 'PLN', receiptNumber: null }
		];
		expect(similarReceipts(receipt, stored).map(entry => [entry.id, entry.matched])).toEqual([
			['no-number', ['date', 'time', 'total']],
			['same-number', ['receiptNumber', 'time']]
		]);
	});

	it('skips in a multi-file import only the same store and day with the same number, or the same total without numbers', () => {
		const receipt = editableFromScan(scan, [], 'EUR');
		const at = new Date('2026-12-18T10:00').getTime();
		const stored = [
			{ id: 'same-number-other-day', storeName: 'Biedronka', purchasedAt: at - 86400000, total: 10.48, currency: 'PLN', receiptNumber: '3460' },
			{ id: 'same-number', storeName: 'Biedronka', purchasedAt: at, total: 99, currency: 'PLN', receiptNumber: '003460' }
		];
		expect(sameSavedReceipt(receipt, stored)?.id).toBe('same-number');
		expect(sameSavedReceipt({ ...receipt, receiptNumber: '' }, [{ id: 'total', storeName: 'Biedronka', purchasedAt: at, total: 10.48, currency: 'PLN' }])?.id).toBe('total');
		expect(sameSavedReceipt(receipt, [{ id: 'other', storeName: 'Biedronka', purchasedAt: at, total: 10.48, currency: 'PLN', receiptNumber: '3461' }])).toBeNull();
	});

	it('normalises receipt numbers for the comparison', () => {
		expect(receiptNumberKey(' 0042/2026 ')).toBe('422026');
		expect(receiptNumberKey('nr 0042-2026')).toBe('NR00422026');
		expect(receiptNumberKey('000')).toBe('0');
		expect(receiptNumberKey(null)).toBe('');
	});

	it('sends the engine names and the receipt language while the read name is kept', () => {
		const withNames: ScanResponse = { ...scan, draft: { ...scan.draft, items: scan.draft.items.map((item, index) => index === 1 ? { ...item, names: { pl: 'Ziemniaki', fr: 'Pommes de terre' } } : item) } };
		const receipt = editableFromScan(withNames, [], 'EUR');
		const body = savePayload(receipt, newClientRequestId())!;
		expect(body.language).toBe('pl');
		expect(body.items[1].names).toEqual({ pl: 'Ziemniaki', fr: 'Pommes de terre' });
		// A name typed over the read one drops them.
		receipt.lines[1].name = 'Bataty';
		expect(savePayload(receipt, newClientRequestId())!.items[1].names).toBeUndefined();
	});

	it('marks a PDF e-receipt as source pdf and sends its number', () => {
		const receipt = editableFromScan({ ...scan, input: 'pdf' }, [], 'EUR');
		expect(receipt.source).toBe('pdf');
		const body = savePayload(receipt, newClientRequestId())!;
		expect(body).toMatchObject({ source: 'pdf', receiptNumber: '3460' });
		expect(validateReceiptBody(body, body.purchasedAt + 1000).ok).toBe(true);
		expect(savePayload({ ...receipt, receiptNumber: '  ' }, newClientRequestId())!.receiptNumber).toBeNull();
	});
});
