import type { RequestHandler } from './$types';
import { redirect } from '@sveltejs/kit';
import { classifyShare } from '#lib/shareTarget';

// "Share to Groly" lands here only when the service worker is not running (it
// normally answers this POST on the device and keeps the shared file locally).
// The server keeps nothing: files cannot be handed over this way, so the receipt
// page asks to share again; a lone web address still goes to the recipe import.
// No address from the shared text is opened.

function recipeOrReceipt(text: string | null, url: string | null, files: number): never {
	const target = classifyShare({ files, text, url });
	if (target.kind === 'recipe') redirect(303, `/rezepte/import?url=${encodeURIComponent(target.url)}`);
	redirect(303, target.kind === 'empty' ? '/zakupy-ceny?share=empty' : '/zakupy-ceny?share=unavailable');
}

/** Installed apps that still have the old manifest share recipe pages by GET ?url=. */
export const GET: RequestHandler = ({ url }) => recipeOrReceipt(url.searchParams.get('text'), url.searchParams.get('url'), 0);

export const POST: RequestHandler = async ({ request }) => {
	let form: FormData | null = null;
	try { form = await request.formData(); } catch { form = null; }
	const text = [form?.get('title'), form?.get('text')].filter((value): value is string => typeof value === 'string' && !!value.trim()).join('\n') || null;
	const url = typeof form?.get('url') === 'string' ? String(form.get('url')) : null;
	const files = form?.getAll('files').filter(value => value instanceof File && value.size > 0).length ?? 0;
	recipeOrReceipt(text, url, files);
};
