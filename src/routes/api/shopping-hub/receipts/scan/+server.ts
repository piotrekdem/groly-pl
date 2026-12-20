import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { OCR_FOR_LANGUAGE, OCR_LIMITS, OcrError, ocrLanguagesFor, receiptLinesOf, recognizeImage, type OcrResult } from '#lib/server/ocrEngine';
import { userProductLocale } from '#lib/server/shoppingProductNames';
import { priceColumnOf, receiptLayout, type ReceiptTemplate } from '#lib/receipts/strategies';
import { findStoreTemplate, templateKey, type StoreLayout } from '#lib/server/receiptTemplates';
import { parseReceiptText, type ReceiptWord } from '#lib/receipts/index';
import { STRIP_WHITELIST, applyStripReread, needsStripReread } from '#lib/receipts/stripReread';
import { PDF_LIMITS, PdfTextError, extractPdfText } from '#lib/server/pdfText';
import { receiptFileKind } from '#lib/receipts/fileKind';
import { MAX_SHARED_TEXT, sharedReceiptLines } from '#lib/shareTarget';
import { scanDraft, type ScanLine } from '#lib/server/receiptScanDraft';
import { secretBox } from '#lib/server/secretBox';
import { readEngineSettings } from '#lib/server/receiptEngines/settings';
import { imageOf, planEngine, readWithEngine } from '#lib/server/receiptEngines/orchestrator';
import { startJob } from '#lib/server/receiptEngines/jobs';
import '#lib/server/receiptEngines/engines';
import { EMAIL_LIMITS, EmailReceiptError, extractEmailReceipt } from '#lib/server/emailReceipt';

// Multipart overhead allowed on top of the image itself.
const FORM_OVERHEAD_BYTES = 64 * 1024;


const OCR_STATUS: Record<OcrError['code'], number> = { ocr_unavailable: 503, ocr_busy: 429, ocr_timeout: 504, ocr_failed: 422 };
const PDF_STATUS = { pdf_unavailable: 503, pdf_failed: 422, pdf_no_text: 422 } as const;
const EMAIL_STATUS = { email_failed: 422, email_no_receipt: 422 } as const;
const MAX_UPLOAD_BYTES = Math.max(OCR_LIMITS.maxImageBytes, PDF_LIMITS.maxPdfBytes, EMAIL_LIMITS.maxBytes);

type ScanInput = 'pdf' | 'image' | 'email' | 'html' | 'text';
const LIMIT: Record<Exclude<ScanInput, 'text'>, number> = { pdf: PDF_LIMITS.maxPdfBytes, image: OCR_LIMITS.maxImageBytes, email: EMAIL_LIMITS.maxBytes, html: EMAIL_LIMITS.maxBytes };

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
		// A photo may be read once more by the engine the admin chose, as a job the
		// browser asks for (only when it said it will ask: `poll=1`).
		let job: { id: string; engine: string } | null = null;
		if (input === 'image' && form.get('poll') === '1') job = startEngineJob(user!.id, bytes, draft, lines);
		return Response.json({
			draft: scanDraft(db, user!.id, draft, lines, input === 'image'),
			// Text and confidence only: word boxes stay on the server.
			lines: lines.map(line => ({ text: line.text, confidence: line.confidence })),
			input,
			...(ocr ? { ocr } : {}),
			...(layout ? { layout } : {}),
			...(pdf ? { pdf } : {}),
			...(email ? { email } : {}),
			...(job ? { job } : {})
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

/** Starts the extra engine reading of a photo when the settings call for one. */
function startEngineJob(userId: string, bytes: Uint8Array, ocr: ReturnType<typeof parseReceiptText>, lines: ScanLine[]): { id: string; engine: string } | null {
	const plan = planEngine(db, userId, readEngineSettings(db), secretBox(), ocr);
	if (!plan.run) return null;
	const { engine } = plan;
	const hints = { country: ocr.country, language: ocr.language, currency: ocr.currency };
	const id = startJob(userId, engine.id, async (signal, progress) => {
		const reading = await readWithEngine(db, userId, engine, imageOf(bytes), hints, ocr, lines, signal, progress);
		if (!reading.ok) return { status: 'fallback', reason: reading.reason };
		// A worse reading is sent too, but only to be looked at: the preview keeps the built-in draft.
		const { engine: quality } = reading.quality;
		return {
			status: 'done', better: reading.better, draft: scanDraft(db, userId, reading.draft, lines, true),
			quality: { items: quality.items, difference: quality.difference, ocrItems: reading.quality.ocr.items, ocrDifference: reading.quality.ocr.difference }
		};
	});
	return id ? { id, engine: engine.id } : null;
}
