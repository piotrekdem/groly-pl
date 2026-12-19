// Packet 4.2: e-receipts from saved e-mails (.eml) and HTML pages, read locally.
// Fixtures are synthetic: example.invalid addresses, made-up shops, no personal data.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseReceiptText } from '#lib/receipts/index';
import { pdfTextLines } from '#lib/server/pdfText';
import { EMAIL_LIMITS, EmailReceiptError, decodeHeaderWords, extractEmailReceipt, htmlToTextLines, isEmail, isHtml, parseMime } from './emailReceipt';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../receipts/fixtures/${name}`, import.meta.url)));
const PDF = fixture('leclerc-e-ticket.pdf');
const PDF_TEXT = readFileSync(new URL('../receipts/fixtures/leclerc-e-ticket.txt', import.meta.url), 'utf8');
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);
// Stands in for pdftotext: answers only for the exact fixture PDF bytes.
const readPdf = vi.fn(async (bytes: Uint8Array) => {
	if (!sameBytes(bytes, PDF)) throw new Error('unexpected PDF bytes');
	return { lines: pdfTextLines(PDF_TEXT), pages: 2, durationMs: 1 };
});
const squeeze = (lines: string[]) => lines.map(line => line.replace(/\s+/gu, ' '));
const asLines = (lines: string[]) => lines.map(text => ({ text, confidence: 100 }));

afterEach(() => { readPdf.mockClear(); vi.restoreAllMocks(); });

describe('file detection', () => {
	it('tells e-mails and HTML pages apart from other files', () => {
		expect(isEmail(fixture('leclerc-e-mail.eml'))).toBe(true);
		expect(isEmail(fixture('intermarche-e-mail.eml'))).toBe(true);
		expect(isHtml(fixture('intermarche-e-mail.html'))).toBe(true);
		expect(isEmail(fixture('intermarche-e-mail.html'))).toBe(false);
		expect(isHtml(fixture('leclerc-e-mail.eml'))).toBe(false);
		expect(isEmail(PDF)).toBe(false);
		expect(isHtml(PDF)).toBe(false);
		expect(isEmail(new TextEncoder().encode('LAIT 1,15\nPAIN 1,20'))).toBe(false);
		expect(isEmail(new TextEncoder().encode('Note: just one header-like line\n\nbody'))).toBe(false);
	});
});

describe('HTML e-receipt', () => {
	const lines = htmlToTextLines(new TextDecoder().decode(fixture('intermarche-e-mail.html')));

	it('keeps table rows as lines with the amount at the end, without tags, scripts, styles or comments', () => {
		expect(squeeze(lines)).toContain('LAIT DEMI ECREME UHT 1L 2 x 0,99 EUR 1,98 EUR A');
		expect(squeeze(lines)).toContain('CRÈME FRAÎCHE 20CL 1,25 EUR A');
		expect(squeeze(lines)).toContain('Date : 05/12/2026 Heure : 18:07');
		const all = lines.join('\n');
		expect(all).not.toMatch(/<|>|document\.write|font-family|LIGNE CACHEE|https?:|\.gif|\.png|\.css/u);
	});

	it('gives the same receipt as the PDF layouts', () => {
		const receipt = parseReceiptText(asLines(lines));
		expect(receipt).toMatchObject({ storeChain: 'Intermarché', currency: 'EUR', purchasedAt: '2026-12-05T18:07', receiptNumber: '0325', total: 5.83, itemsTotal: 5.83, warnings: [] });
		expect(receipt.items.map(item => [item.name, item.quantity, item.unit, item.price])).toEqual([
			['LAIT DEMI ECREME UHT 1L', 2, null, 1.98],
			['PAIN DE MIE COMPLET', 1, null, 1.49],
			['CRÈME FRAÎCHE 20CL', 1, null, 1.25],
			['CAROTTES VRAC', 0.742, 'kg', 1.11]
		]);
	});

	it('reads a stand-alone .html file', async () => {
		const text = await extractEmailReceipt(fixture('intermarche-e-mail.html'), 'html', readPdf);
		expect(text.source).toBe('html');
		expect(text.lines).toEqual(lines);
	});
});

describe('.eml messages', () => {
	it('prefers the PDF attachment, decoded from base64, over the HTML body', async () => {
		const text = await extractEmailReceipt(fixture('leclerc-e-mail.eml'), 'email', readPdf);
		expect(readPdf).toHaveBeenCalledTimes(1);
		expect(text).toMatchObject({ source: 'pdf', pages: 2 });
		const receipt = parseReceiptText(asLines(text.lines));
		expect(receipt).toMatchObject({ storeChain: 'E.Leclerc', total: 27.48, itemsTotal: 27.48, receiptNumber: '4521', warnings: [] });
		expect(receipt.items).toHaveLength(9);
	});

	it('reads the MIME tree: nested multiparts, encoded file names, charsets', () => {
		const parts = parseMime(fixture('leclerc-e-mail.eml'));
		expect(parts.map(part => [part.contentType, part.disposition, part.filename])).toEqual([
			['text/plain', null, null],
			['text/html', null, null],
			['application/pdf', 'attachment', 'ticket E.Leclerc 18-12-2026.pdf']
		]);
		expect(decodeHeaderWords('=?ISO-8859-1?Q?Votre_ticket_Intermarch=E9?=')).toBe('Votre ticket Intermarché');
		expect(decodeHeaderWords('=?UTF-8?B?WsWCb3R5?= paragon')).toBe('Złoty paragon');
	});

	it('uses the HTML body (quoted-printable, ISO-8859-1) when there is no PDF', async () => {
		const text = await extractEmailReceipt(fixture('intermarche-e-mail.eml'), 'email', readPdf);
		expect(readPdf).not.toHaveBeenCalled();
		expect(text.source).toBe('html');
		expect(squeeze(text.lines)).toContain('CRÈME FRAÎCHE 20CL 1,25 EUR A');
		expect(parseReceiptText(asLines(text.lines))).toMatchObject({ total: 5.83, itemsTotal: 5.83, warnings: [] });
	});

	it('falls back to the plain-text body', async () => {
		const eml = 'From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: Ticket\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nMLEKO 3,49\r\nSUMA PLN 3,49\r\n';
		const text = await extractEmailReceipt(new TextEncoder().encode(eml), 'email', readPdf);
		expect(text).toEqual({ lines: ['MLEKO 3,49', 'SUMA PLN 3,49'], source: 'text' });
	});

	it('refuses messages without a receipt and broken or oversized files with stable codes', async () => {
		const code = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error instanceof EmailReceiptError ? error.code : String(error));
		const empty = 'From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: x\r\nContent-Type: image/png\r\n\r\nxyz';
		expect(await code(extractEmailReceipt(new TextEncoder().encode(empty), 'email', readPdf))).toBe('email_no_receipt');
		const broken = 'From: a@example.invalid\r\nTo: b@example.invalid\r\nSubject: x\r\nContent-Type: multipart/mixed\r\n\r\nxyz';
		expect(await code(extractEmailReceipt(new TextEncoder().encode(broken), 'email', readPdf))).toBe('email_failed');
		expect(await code(extractEmailReceipt(new Uint8Array(EMAIL_LIMITS.maxBytes + 1), 'email', readPdf))).toBe('email_failed');
		expect(await code(extractEmailReceipt(new TextEncoder().encode('<html><body><script>x</script></body></html>'), 'html', readPdf))).toBe('email_no_receipt');
	});
});

describe('no network', () => {
	it('opens no link or remote image while reading', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		await extractEmailReceipt(fixture('intermarche-e-mail.eml'), 'email', readPdf);
		await extractEmailReceipt(fixture('intermarche-e-mail.html'), 'html', readPdf);
		await extractEmailReceipt(fixture('leclerc-e-mail.eml'), 'email', readPdf);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('has no network code at all', () => {
		const source = readFileSync(new URL('./emailReceipt.ts', import.meta.url), 'utf8');
		expect(source).not.toMatch(/\bfetch\s*\(|node:(?:http|https|net|tls|dns|dgram)|XMLHttpRequest|WebSocket|child_process|\beval\s*\(|new Function/u);
	});

	it('the fixtures hold no personal data', () => {
		for (const name of ['leclerc-e-mail.eml', 'intermarche-e-mail.eml', 'intermarche-e-mail.html']) {
			const text = new TextDecoder('latin1').decode(fixture(name));
			const addresses = text.match(/[\w.+-]+@[\w.-]+/gu) ?? [];
			expect(addresses.every(address => address.endsWith('example.invalid'))).toBe(true);
			const urls = text.match(/https?:\/\/[^\s"'<>]+/gu) ?? [];
			expect(urls.every(url => new URL(url).hostname.endsWith('example.invalid'))).toBe(true);
			expect(text).not.toMatch(/\b\d{4}[ *X]{1,3}\d{4}\b|\bSIRET\b|\b0\d(?:[ .]?\d{2}){4}\b/u);
		}
	});
});
