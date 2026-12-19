// Runs the real pdftotext (poppler-utils) on the committed PDF fixtures. Skipped
// where the binary is missing, unless REQUIRE_PDFTOTEXT=1 (CI installs it, and
// the Docker image ships it).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractPdfText } from './pdfText';
import { parseReceiptText } from '#lib/receipts/index';

const installed = spawnSync(process.env.PDFTOTEXT_BIN || 'pdftotext', ['-v']).status === 0;
const required = process.env.REQUIRE_PDFTOTEXT === '1';
const FIXTURES = new URL('../receipts/fixtures/', import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(name, FIXTURES)));

describe.skipIf(!installed && !required)('pdftotext on real PDF files', () => {
	it('reads both pages of the E.Leclerc e-receipt into the parser', async () => {
		const text = await extractPdfText(fixture('leclerc-e-ticket.pdf'));
		expect(text.pages).toBe(2);
		const draft = parseReceiptText(text.lines.map(line => ({ text: line, confidence: 100 })));
		expect(draft).toMatchObject({ storeName: 'E.Leclerc', country: 'FR', currency: 'EUR', purchasedAt: '2026-12-18T17:42', receiptNumber: '4521', total: 27.48, itemsTotal: 27.48, warnings: [] });
		expect(draft.items.map(item => item.name)).toEqual([
			'CAFE MOULU PUR ARABICA 250G', 'BISCUITS SABLES NATURE', 'PATES COQUILLETTES 500G', 'YAOURT NATURE X8',
			'BEURRE DOUX 250G', 'LAIT DEMI ECREME 1L', 'POMMES GOLDEN', 'BANANES', 'LESSIVE LIQUIDE 2L'
		]);
	});

	it('refuses a scanned PDF and an empty page with pdf_no_text', async () => {
		await expect(extractPdfText(fixture('scanned-no-text.pdf'))).rejects.toMatchObject({ code: 'pdf_no_text' });
		await expect(extractPdfText(fixture('empty-page.pdf'))).rejects.toMatchObject({ code: 'pdf_no_text' });
	});

	it('refuses a damaged PDF with pdf_failed', async () => {
		await expect(extractPdfText(new TextEncoder().encode('%PDF-1.7\nnot really a pdf'))).rejects.toMatchObject({ code: 'pdf_failed' });
	});
});
