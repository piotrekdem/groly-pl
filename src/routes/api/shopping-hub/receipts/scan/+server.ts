import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { db } from '#lib/db';
import { shoppingError } from '#lib/shoppingErrors';
import { OCR_FOR_LANGUAGE, OCR_LIMITS, OcrError, ocrLanguagesFor, recognizeImage, type OcrResult } from '#lib/server/ocrEngine';
import { userProductLocale } from '#lib/server/shoppingProductNames';
import { extractBarcode, matchReceiptItems } from '#lib/server/receiptMatching';
import { parseReceiptText } from '#lib/receipts/index';
import { receiptIdentifiers } from '#lib/receipts/qr';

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

/**
 * POST multipart/form-data { image: File, country?: ISO country code such as 'PL', 'FR', 'DE', 'GB' }.
 * Reads the receipt photo with the local OCR engine and returns a draft to be
 * checked by the user. Nothing is stored: not the photo (kept in memory only,
 * never written to disk or logged) and not the receipt.
 */
export const POST: RequestHandler = async (event) => {
	const { error, user } = authGuard(event);
	if (error) return error;
	const declaredLength = Number(event.request.headers.get('content-length'));
	if (Number.isFinite(declaredLength) && declaredLength > OCR_LIMITS.maxImageBytes + FORM_OVERHEAD_BYTES) return shoppingError('image_too_large', 413);
	if (!(event.request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) return shoppingError('invalid_request', 400);

	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		return shoppingError('invalid_request', 400);
	}
	const file = form.get('image');
	if (!(file instanceof File)) return shoppingError('invalid_request', 400);
	if (file.size > OCR_LIMITS.maxImageBytes) return shoppingError('image_too_large', 413);
	const rawCountry = form.get('country');
	const forcedCountry = typeof rawCountry === 'string' && /^[A-Z]{2}$/u.test(rawCountry) ? rawCountry : null;
	if (rawCountry !== null && rawCountry !== '' && !forcedCountry) return shoppingError('invalid_request', 400);

	const image = new Uint8Array(await file.arrayBuffer());
	if (!image.length || !imageKind(image)) return shoppingError('unsupported_image', 415);

	try {
		const appLang = userProductLocale(db, user!.id);
		let languages = ocrLanguagesFor(forcedCountry, appLang);
		let ocr: OcrResult = await recognizeImage(image, { languages });
		let lines = ocr.lines.map(line => ({ text: line.text, confidence: line.confidence }));
		let draft = parseReceiptText(lines, { country: forcedCountry });
		// The receipt turned out to be in another language: read it once more with
		// that language's data loaded.
		const needed = draft.language ? OCR_FOR_LANGUAGE[draft.language] : null;
		if (!forcedCountry && draft.country && needed && !languages.includes(needed)) {
			languages = ocrLanguagesFor(draft.country);
			const second = await recognizeImage(image, { languages });
			ocr = { ...second, durationMs: ocr.durationMs + second.durationMs };
			lines = ocr.lines.map(line => ({ text: line.text, confidence: line.confidence }));
			draft = parseReceiptText(lines, { country: draft.country });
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
			ocr: { languages: ocr.languages, durationMs: ocr.durationMs }
		});
	} catch (failure) {
		if (failure instanceof OcrError) {
			const response = shoppingError(failure.code, OCR_STATUS[failure.code]);
			if (failure.code === 'ocr_busy') response.headers.set('Retry-After', '5');
			return response;
		}
		throw failure;
	}
};
