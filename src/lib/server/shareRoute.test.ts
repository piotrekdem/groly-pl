import { describe, expect, it } from 'vitest';
import * as shareRoute from '../../routes/udostepnij/+server';

// The server fallback of "Share to Groly" keeps nothing and opens no address:
// it only redirects, so these tests check where each kind of share is sent.

function event(method: 'GET' | 'POST', query = '', form?: FormData) {
	const url = new URL(`/udostepnij${query}`, 'http://localhost');
	return { url, params: {}, route: { id: '/udostepnij' }, locals: {}, request: new Request(url, { method, body: form }) } as never;
}

async function location(run: () => unknown): Promise<{ status: number; location: string }> {
	try {
		await run();
	} catch (error) {
		const redirect = error as { status: number; location: string };
		return { status: redirect.status, location: redirect.location };
	}
	throw new Error('expected a redirect');
}

describe('/udostepnij fallback', () => {
	it('sends a lone recipe address shared by GET to the recipe import', async () => {
		const result = await location(() => shareRoute.GET(event('GET', '?url=https%3A%2F%2Fexample.invalid%2Fpierogi')));
		expect(result).toEqual({ status: 303, location: '/rezepte/import?url=https%3A%2F%2Fexample.invalid%2Fpierogi' });
	});

	it('asks to share again when files or receipt text reach the server', async () => {
		const form = new FormData();
		form.set('files', new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], { type: 'application/pdf' }), 'ticket.pdf');
		expect(await location(() => shareRoute.POST(event('POST', '', form)))).toEqual({ status: 303, location: '/zakupy-ceny?share=unavailable' });
		const text = new FormData();
		text.set('text', 'Biedronka\nSUMA PLN 7,99');
		expect(await location(() => shareRoute.POST(event('POST', '', text)))).toEqual({ status: 303, location: '/zakupy-ceny?share=unavailable' });
	});

	it('reports an empty share', async () => {
		expect(await location(() => shareRoute.POST(event('POST', '', new FormData())))).toEqual({ status: 303, location: '/zakupy-ceny?share=empty' });
		expect(await location(() => shareRoute.GET(event('GET')))).toEqual({ status: 303, location: '/zakupy-ceny?share=empty' });
	});
});
