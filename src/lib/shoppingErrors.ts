// Stable error codes returned by /api/shopping-hub/*. The client maps them to
// localized texts in messages/{pl,fr,en,de}.json (keys: shopping_error_<code>).
export const SHOPPING_ERROR_CODES = [
	'invalid_request',
	'invalid_product',
	'invalid_barcode',
	'invalid_price',
	'invalid_currency',
	'invalid_receipt',
	'invalid_date',
	'invalid_receipt_line',
	'product_not_found',
	'receipt_not_found',
	'list_not_found',
	'forbidden',
	'duplicate_product_name',
	'barcode_conflict',
	'barcode_name_conflict',
	'merge_same_product',
	'invalid_name_locale',
	'ocr_unavailable',
	'ocr_busy',
	'image_too_large',
	'unsupported_image',
	'ocr_failed',
	'ocr_timeout',
	'pdf_unavailable',
	'pdf_failed',
	'pdf_no_text',
	'email_failed',
	'email_no_receipt'
] as const;

export type ShoppingErrorCode = typeof SHOPPING_ERROR_CODES[number];

export function isShoppingErrorCode(value: unknown): value is ShoppingErrorCode {
	return typeof value === 'string' && (SHOPPING_ERROR_CODES as readonly string[]).includes(value);
}

/** JSON error response: { error: code, ...details }. */
export function shoppingError(code: ShoppingErrorCode, status: number, details: Record<string, unknown> = {}): Response {
	return Response.json({ ...details, error: code }, { status });
}

/**
 * Localized text for an API error body. `messages` is the app's message table
 * (`t` from #lib/i18n.svelte); unknown or missing codes use the generic text.
 */
export function shoppingErrorText(body: unknown, messages: Record<string, string>): string {
	const code = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
	const key = isShoppingErrorCode(code) ? `shopping_error_${code}` : 'shopping_error_generic';
	return messages[key] || messages.shopping_error_generic || String(code ?? '');
}

/** Error carrying a stable code through a transaction. */
export class ShoppingApiError extends Error {
	constructor(readonly code: ShoppingErrorCode, readonly status: number, readonly details: Record<string, unknown> = {}) {
		super(code);
		this.name = 'ShoppingApiError';
	}

	toResponse(): Response {
		return shoppingError(this.code, this.status, this.details);
	}
}
