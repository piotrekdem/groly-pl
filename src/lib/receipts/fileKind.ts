// What a receipt file is, decided by its bytes (signature), never by its name or
// declared type. Pure code, used in the browser, the service worker and the server.

/** Largest receipt file accepted anywhere (photo, PDF, e-mail, HTML), in bytes. */
export const MAX_RECEIPT_FILE_BYTES = 8 * 1024 * 1024;

export type ReceiptFileKind = 'pdf' | 'image' | 'email' | 'html';

const latin1 = (bytes: Uint8Array, size: number) => {
	let text = '';
	const end = Math.min(bytes.length, size);
	for (let index = 0; index < end; index++) text += String.fromCharCode(bytes[index]);
	return text;
};
const withoutBom = (text: string) => text.replace(/^\xEF\xBB\xBF|^\uFEFF/u, '');

/** `%PDF-` within the first kilobyte, as readers accept a little leading junk. */
export function isPdf(bytes: Uint8Array): boolean {
	const limit = Math.min(bytes.length, 1024) - 5;
	for (let index = 0; index <= limit; index++) {
		if (bytes[index] === 0x25 && bytes[index + 1] === 0x50 && bytes[index + 2] === 0x44 && bytes[index + 3] === 0x46 && bytes[index + 4] === 0x2d) return true;
	}
	return false;
}

/** JPEG or PNG by content. */
export function imageKind(bytes: Uint8Array): 'jpeg' | 'png' | null {
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
	const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (bytes.length >= png.length && png.every((value, index) => bytes[index] === value)) return 'png';
	return null;
}

/** A saved e-mail: RFC 822 header lines first, with at least two typical mail headers. */
export function isEmail(bytes: Uint8Array): boolean {
	const block = withoutBom(latin1(bytes, 4096)).split(/\r?\n\r?\n/u)[0];
	if (!/^[A-Za-z][A-Za-z0-9-]*:/u.test(block)) return false;
	const names = [...block.matchAll(/^([A-Za-z][A-Za-z0-9-]*):/gmu)].map(match => match[1].toLowerCase());
	return names.filter(name => ['from', 'to', 'subject', 'date', 'mime-version', 'message-id'].includes(name)).length >= 2;
}

/** An HTML page: a doctype or an <html>, <head>, <body>, <table> or <div> tag at the start. */
export function isHtml(bytes: Uint8Array): boolean {
	const start = withoutBom(latin1(bytes, 2048)).trimStart().toLowerCase();
	return /^<!doctype html|^<html\b|^<\?xml[^>]*>\s*<html\b|^<(?:meta|head|body|table|div)\b/u.test(start);
}

export function receiptFileKind(bytes: Uint8Array): ReceiptFileKind | null {
	if (!bytes.length) return null;
	return isPdf(bytes) ? 'pdf' : imageKind(bytes) ? 'image' : isEmail(bytes) ? 'email' : isHtml(bytes) ? 'html' : null;
}
