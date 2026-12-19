import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { OCR_FOR_LANGUAGE, OCR_LIMITS, OcrError, ocrLanguagesFor, receiptLinesOf, recognizeImage, type OcrResult } from '#lib/server/ocrEngine';
import { userProductLocale } from '#lib/server/shoppingProductNames';
import { extractBarcode, matchReceiptItems, receiptNameDictionary } from '#lib/server/receiptMatching';
import { suggestName } from '#lib/receipts/nameDictionary';
import { priceColumnOf, receiptLayout, type ReceiptTemplate } from '#lib/receipts/strategies';
import { findStoreTemplate, templateKey, type StoreLayout } from '#lib/server/receiptTemplates';
import { parseReceiptText, type ReceiptWord } from '#lib/receipts/index';
import { STRIP_WHITELIST, applyStripReread, needsStripReread } from '#lib/receipts/stripReread';
import { PDF_LIMITS, PdfTextError, extractPdfText } from '#lib/server/pdfText';
import { receiptFileKind } from '#lib/receipts/fileKind';
import { MAX_SHARED_TEXT, sharedReceiptLines } from '#lib/shareTarget';
import { receiptIdentifiers } from '#lib/receipts/qr';
import { EMAIL_LIMITS, EmailReceiptError, extractEmailReceipt } from '#lib/server/emailReceipt';

// Multipart overhead allowed on top of the image itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;


const OCR_STATUS: Record<OcrError['code'], number> = { ocr_unavailable: 503, ocr_busy: 429, ocr_timeout: 504, ocr_failed: 422 };
const PDF_STATUS = { pdf_unavailable: 503, pdf_failed: 422, pdf_no_text: 422 } as const;
const EMAIL_STATUS = { email_failed: 422, email_no_receipt: 422 } as const;
const MAX_UPLOAD_BYTES = Math.max(OCR_LIMITS.maxImageBytes, PDF_LIMITS.maxPdfBytes, EMAIL_LIMITS.maxBytes);

type ScanInput = 'pdf' | 'image' | 'email' | 'html' | 'text';
const LIMIT: Record<Exclude<ScanInput, 'text'>, number> = { pdf: PDF_LIMITS.maxPdfBytes, image: OCR_LIMITS.maxImageBytes, email: EMAIL_LIMITS.maxBytes, html: EMAIL_LIMITS.maxBytes };

type ScanLine = { text: string; confidence: number; height?: number | null; words?: ReceiptWord[] };

/** Rows of an item on the photo (pixels): from the top of its highest word to the bottom of its lowest. */
function itemBox(lines: ScanLine[], indexes: number[]): { top: number; height: number } | null {
	const words = indexes.flatMap(index => lines[index]?.words ?? []);
	if (!words.length) return null;
	const top = Math.min(...words.map(word => word.top));
	const bottom = Math.max(...words.map(word => word.top + word.height));
	return { top, height: bottom - top };
}

/**
 * POST multipart/form-data { image: File, country?: ISO country code such as 'PL', 'FR', 'DE', 'GB' }.
 * The file is a receipt photo (JPEG/PNG, read with the local OCR engine), a
 * PDF e-receipt (its text layer read locally with pdftotext, no OCR), or an
 * e-receipt e-mail (.eml, its PDF attachment or HTML/text body) or HTML page,
 * turned into text locally without running scripts or opening links. Instead of a
 * file, `text` may hold receipt text shared from another app ("Share to Groly");
 * web addresses in it are dropped, never opened. Returns a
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
	const sharedText = form.get('text');
	const textOnly = !(file instanceof File) && typeof sharedText === 'string' && sharedText.trim() !== '';
	if (!(file instanceof File) && !textOnly) return shoppingError('invalid_request', 400);
	if (textOnly && (sharedText as string).length > MAX_SHARED_TEXT) return shoppingError('image_too_large', 413);
	if (file instanceof File && file.size > MAX_UPLOAD_BYTES) return shoppingError('image_too_large', 413);
	const rawCountry = form.get('country');
	const forcedCountry = typeof rawCountry === 'string' && /^[A-Z]{2}$/u.test(rawCountry) ? rawCountry : null;
	if (rawCountry !== null && rawCountry !== '' && !forcedCountry) return shoppingError('invalid_request', 400);

	const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array();
	if (!textOnly && !bytes.length) return shoppingError('unsupported_image', 415);
	// Decided by the content, whatever the file name or declared type says.
	const input: ScanInput | null = textOnly ? 'text' : receiptFileKind(bytes);
	if (!input) return shoppingError('unsupported_image', 415);
	if (input !== 'text' && bytes.length > LIMIT[input]) return shoppingError('image_too_large', 413);

	try {
		let lines: ScanLine[];
		let draft: ReturnType<typeof parseReceiptText>;
		let ocr: { languages: string[]; durationMs: number; reread?: boolean } | null = null;
		let layout: (StoreLayout & { fromTemplate?: boolean }) | null = null;
		let pdf: { pages: number; durationMs: number } | null = null;
		let email: { source: 'pdf' | 'html' | 'text'; pages?: number } | null = null;
		if (input === 'text') {
			lines = sharedReceiptLines(sharedText as string).map(line => ({ text: line, confidence: 100 }));
			draft = parseReceiptText(lines, { country: forcedCountry });
		} else if (input === 'email' || input === 'html') {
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
			lines = receiptLinesOf(result.lines);
			draft = parseReceiptText(lines, { country: forcedCountry, ocr: true });
			// The receipt turned out to be in another language: read it once more with
			// that language's data loaded.
			const needed = draft.language ? OCR_FOR_LANGUAGE[draft.language] : null;
			if (!forcedCountry && draft.country && needed && !languages.includes(needed)) {
				languages = ocrLanguagesFor(draft.country);
				const second = await recognizeImage(bytes, { languages });
				result = { ...second, durationMs: result.durationMs + second.durationMs };
				lines = receiptLinesOf(result.lines);
				draft = parseReceiptText(lines, { country: draft.country, ocr: true });
			}
			// The user's confirmed receipts of this store say how it reads best.
			const country = forcedCountry ?? draft.country;
			const storeKey = templateKey(draft.storeChain, draft.storeName);
			const template: ReceiptTemplate | null = findStoreTemplate(db, user!.id, storeKey);
			if (template) draft = parseReceiptText(lines, { country, ocr: true, template });
			// Amounts missing or not adding up: the price column is read once more, digits only.
			let reread: boolean | undefined;
			const column = needsStripReread(draft) ? priceColumnOf(lines, template) : null;
			if (column) {
				const strip = await recognizeImage(bytes, { languages: ['eng'], psm: 6, whitelist: STRIP_WHITELIST });
				const second = applyStripReread(result.lines, draft, column, strip.lines.flatMap(line => line.words),
					merged => parseReceiptText(receiptLinesOf(merged), { country, ocr: true, template }));
				if (second.improved) {
					draft = second.draft;
					lines = receiptLinesOf(second.lines);
				}
				reread = second.improved;
				result = { ...result, durationMs: result.durationMs + strip.durationMs };
			}
			ocr = { languages: result.languages, durationMs: result.durationMs, ...(reread !== undefined ? { reread } : {}) };
			layout = storeKey && draft.strategy ? { storeKey, ...receiptLayout(lines, draft.strategy), ...(template ? { fromTemplate: true } : {}) } : null;
		}
		// Transaction, register and terminal numbers identify the receipt, not a product.
		// The receipt number is a hint against saving it twice, never a product EAN.
		const receiptIds = receiptIdentifiers(lines);
		const receiptDigits = draft.receiptNumber?.replace(/\D/gu, '');
		if (receiptDigits && receiptDigits.length >= 8) receiptIds.add(receiptDigits);
		const items = draft.items.map(item => {
			const { name, barcode } = extractBarcode(item.name, receiptIds);
			// An EAN printed on its own line of a table receipt ("3410532200668 479,90").
			const coded = barcode ?? (item.code ? extractBarcode(item.code, receiptIds).barcode : null);
			return { ...item, name, barcode: coded };
		});
		const matches = matchReceiptItems(db, user!.id, items);
		// A name to check (photo read with doubt) gets the nearest name the user already knows, as a suggestion.
		const doubtful = input === 'image' && items.some(item => item.lowConfidence);
		const dictionary = doubtful ? receiptNameDictionary(db, user!.id, draft.storeName) : [];
		return Response.json({
			draft: { ...draft, items: items.map((item, index) => ({
				...item, match: matches[index],
				...(input === 'image' ? { box: itemBox(lines, item.lines) } : {}),
				...(item.lowConfidence && dictionary.length ? { suggestion: suggestName(item.name, dictionary) } : {})
			})) },
			// Text and confidence only: word boxes stay on the server.
			lines: lines.map(line => ({ text: line.text, confidence: line.confidence })),
			input,
			...(ocr ? { ocr } : {}),
			...(layout ? { layout } : {}),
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
