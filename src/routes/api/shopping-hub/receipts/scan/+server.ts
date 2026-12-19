import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { OCR_FOR_LANGUAGE, OCR_LIMITS, OcrError, ocrLanguagesFor, recognizeImage, type OcrResult } from '#lib/server/ocrEngine';
import { userProductLocale } from '#lib/server/shoppingProductNames';
import { extractBarcode, matchReceiptItems } from '#lib/server/receiptMatching';
import { parseReceiptText } from '#lib/receipts/index';
import { PDF_LIMITS, PdfTextError, extractPdfText, isPdf } from '#lib/server/pdfText';
import { receiptIdentifiers } from '#lib/receipts/qr';
import { EMAIL_LIMITS, EmailReceiptError, extractEmailReceipt, isEmail, isHtml } from '#lib/server/emailReceipt';

// Multipart overhead allowed on top of the image itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;

/** JPEG or PNG by content, whatever the file name or declared type says. */
function imageKind(bytes: Uint8Array): 'jpeg' | 'png' | null {
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
	const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (bytes.length >= png.length && png.every((value, index) => bytes[index] === value)) return 'png';
	return null;
}

const OCR_STATUS: Record<OcrError['code'], number> = { ocr_unavailable: 503, ocr_busy: 429, ocr_timeout: 504, ocr_failed: 422 };
const PDF_STATUS = { pdf_unavailable: 503, pdf_failed: 422, pdf_no_text: 422 } as const;
const EMAIL_STATUS = { email_failed: 422, email_no_receipt: 422 } as const;
const MAX_UPLOAD_BYTES = Math.max(OCR_LIMITS.maxImageBytes, PDF_LIMITS.maxPdfBytes, EMAIL_LIMITS.maxBytes);

type ScanInput = 'pdf' | 'image' | 'email' | 'html';
const LIMIT: Record<ScanInput, number> = { pdf: PDF_LIMITS.maxPdfBytes, image: OCR_LIMITS.maxImageBytes, email: EMAIL_LIMITS.maxBytes, html: EMAIL_LIMITS.maxBytes };

type ScanLine = { text: string; confidence: number };

/**
 * POST multipart/form-data { image: File, country?: ISO country code such as 'PL', 'FR', 'DE', 'GB' }.
 * The file is a receipt photo (JPEG/PNG, read with the local OCR engine), a
 * PDF e-receipt (its text layer read locally with pdftotext, no OCR), or an
 * e-receipt e-mail (.eml, its PDF attachment or HTML/text body) or HTML page,
 * turned into text locally without running scripts or opening links. Returns a
 * draft to be checked by the user. Nothing is stored: not the file (kept in
 * memory only, never written to disk or logged) and not the receipt.
 */
export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const declaredLength = Number(event.request.headers.get('content-length'));
	if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) return shoppingError('image_too_large', 413);
	if (!(event.request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) return shoppingError('invalid_request', 400);

	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		return shoppingError('invalid_request', 400);
	}
	const file = form.get('image');
	if (!(file instanceof File)) return shoppingError('invalid_request', 400);
	if (file.size > MAX_UPLOAD_BYTES) return shoppingError('image_too_large', 413);
	const rawCountry = form.get('country');
	const forcedCountry = typeof rawCountry === 'string' && /^[A-Z]{2}$/u.test(rawCountry) ? rawCountry : null;
	if (rawCountry !== null && rawCountry !== '' && !forcedCountry) return shoppingError('invalid_request', 400);

	const bytes = new Uint8Array(await file.arrayBuffer());
	if (!bytes.length) return shoppingError('unsupported_image', 415);
	// Decided by the content, whatever the file name or declared type says.
	const input: ScanInput | null = isPdf(bytes) ? 'pdf' : imageKind(bytes) ? 'image' : isEmail(bytes) ? 'email' : isHtml(bytes) ? 'html' : null;
	if (!input) return shoppingError('unsupported_image', 415);
	if (bytes.length > LIMIT[input]) return shoppingError('image_too_large', 413);

	try {
		let lines: ScanLine[];
		let draft: ReturnType<typeof parseReceiptText>;
		let ocr: { languages: string[]; durationMs: number } | null = null;
		let pdf: { pages: number; durationMs: number } | null = null;
		let email: { source: 'pdf' | 'html' | 'text'; pages?: number } | null = null;
		if (input === 'email' || input === 'html') {
			const text = await extractEmailReceipt(bytes, input);
			lines = text.lines.map(line => ({ text: line, confidence: 100 }));
			draft = parseReceiptText(lines, { country: forcedCountry });
			email = { source: text.source, ...(text.pages ? { pages: text.pages } : {}) };
		} else if (input === 'pdf') {
			// E-receipt: the text layer is exact, so it goes straight to the parser.
			const text = await extractPdfText(bytes);
			lines = text.lines.map(line => ({ text: line, confidence: 100 }));
			draft = parseReceiptText(lines, { country: forcedCountry });
			pdf = { pages: text.pages, durationMs: text.durationMs };
		} else {
			const appLang = userProductLocale(db, user!.id);
			let languages = ocrLanguagesFor(forcedCountry, appLang);
			let result: OcrResult = await recognizeImage(bytes, { languages });
			lines = result.lines.map(line => ({ text: line.text, confidence: line.confidence }));
			draft = parseReceiptText(lines, { country: forcedCountry });
			// The receipt turned out to be in another language: read it once more with
			// that language's data loaded.
			const needed = draft.language ? OCR_FOR_LANGUAGE[draft.language] : null;
			if (!forcedCountry && draft.country && needed && !languages.includes(needed)) {
				languages = ocrLanguagesFor(draft.country);
				const second = await recognizeImage(bytes, { languages });
				result = { ...second, durationMs: result.durationMs + second.durationMs };
				lines = result.lines.map(line => ({ text: line.text, confidence: line.confidence }));
				draft = parseReceiptText(lines, { country: draft.country });
			}
			ocr = { languages: result.languages, durationMs: result.durationMs };
		}
		// Transaction, register and terminal numbers identify the receipt, not a product.
		// The receipt number is a hint against saving it twice, never a product EAN.
		const receiptIds = receiptIdentifiers(lines);
		const receiptDigits = draft.receiptNumber?.replace(/\D/gu, '');
		if (receiptDigits && receiptDigits.length >= 8) receiptIds.add(receiptDigits);
		const items = draft.items.map(item => {
			const { name, barcode } = extractBarcode(item.name, receiptIds);
			return { ...item, name, barcode };
		});
		const matches = matchReceiptItems(db, user!.id, items);
		return Response.json({
			draft: { ...draft, items: items.map((item, index) => ({ ...item, match: matches[index] })) },
			lines,
			input,
			...(ocr ? { ocr } : {}),
			...(pdf ? { pdf } : {}),
			...(email ? { email } : {})
		});
	} catch (failure) {
		if (failure instanceof OcrError) {
			const response = shoppingError(failure.code, OCR_STATUS[failure.code]);
			if (failure.code === 'ocr_busy') response.headers.set('Retry-After', '5');
			return response;
		}
		if (failure instanceof EmailReceiptError) return shoppingError(failure.code, EMAIL_STATUS[failure.code]);
		if (failure instanceof PdfTextError) {
			if (failure.code === 'pdf_busy') {
				const response = shoppingError('ocr_busy', 429);
				response.headers.set('Retry-After', '5');
				return response;
			}
			return shoppingError(failure.code, PDF_STATUS[failure.code]);
		}
		throw failure;
	}
};
