import type { RequestHandler } from './$types';
import { authGuard } from '#lib/auth/middleware';
import { parseRecipeHtml } from '#lib/server/recipeImport';
import { decodeText } from '#lib/server/emailReceipt';
import { isHtml } from '#lib/receipts/fileKind';
import { MAX_RECIPE_TEXT, parseRecipeText } from '#lib/recipeTextImport';

const MAX_RECIPE_FILE_BYTES = 2 * 1024 * 1024;

/**
 * A recipe from a saved HTML page (form field `file`) or pasted text (`text`),
 * read on this server only: no address in it is opened and no image is loaded,
 * so the preview has no picture. The result has the shape of the URL import.
 */
export const POST: RequestHandler = async event => {
	const { error } = authGuard(event);
	if (error) return error;
	let text: string | null = null;
	let html: string | null = null;
	const type = event.request.headers.get('content-type') ?? '';
	try {
		if (type.includes('multipart/form-data')) {
			const form = await event.request.formData();
			const file = form.get('file');
			const pasted = form.get('text');
			if (file instanceof File) {
				if (file.size > MAX_RECIPE_FILE_BYTES) return Response.json({ error: 'FILE_TOO_LARGE' }, { status: 413 });
				const bytes = new Uint8Array(await file.arrayBuffer());
				const content = decodeText(bytes);
				if (isHtml(bytes)) html = content;
				else if (!/[\u0000-\u0008\u000e-\u001f]/u.test(content.slice(0, 4096))) text = content;
				else return Response.json({ error: 'UNSUPPORTED_FILE' }, { status: 415 });
			} else if (typeof pasted === 'string') text = pasted;
		} else {
			const body = await event.request.json() as { text?: unknown };
			if (typeof body?.text === 'string') text = body.text;
		}
	} catch {
		return Response.json({ error: 'INVALID_REQUEST' }, { status: 400 });
	}
	if (html === null && (text === null || !text.trim())) return Response.json({ error: 'INVALID_REQUEST' }, { status: 400 });
	if (text !== null && text.length > MAX_RECIPE_TEXT) return Response.json({ error: 'TEXT_TOO_LONG' }, { status: 413 });
	const recipe = html !== null ? parseRecipeHtml(html) : parseRecipeText(text!);
	if (!recipe || (!recipe.ingredients.length && !recipe.steps.length)) return Response.json({ error: 'NO_RECIPE_FOUND' }, { status: 422 });
	return Response.json({ ...recipe, imageUrl: null, sourceUrl: '' });
};
