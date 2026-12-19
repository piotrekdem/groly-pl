// Local reading of e-receipts sent by e-mail: a saved message (.eml, MIME) or a
// stand-alone HTML page (.html). Everything happens in memory on the server:
// - MIME parts are decoded here (base64, quoted-printable, charsets), nothing else
//   is called; a PDF attachment goes to the existing local pdftotext reader;
// - HTML is turned into text by removing tags. Scripts, styles, comments and
//   embedded objects are dropped without being run, and no link, remote image or
//   stylesheet in the message is ever opened (there is no network code here);
// - the file is not written to disk or logged.

import { extractPdfText, isPdf, type PdfTextResult } from '#lib/server/pdfText';

export type EmailErrorCode = 'email_failed' | 'email_no_receipt';

export class EmailReceiptError extends Error {
	constructor(public code: EmailErrorCode, message: string = code) {
		super(message);
		this.name = 'EmailReceiptError';
	}
}

export const EMAIL_LIMITS = {
	/** Largest accepted .eml or .html file, in bytes. */
	maxBytes: 8 * 1024 * 1024,
	/** MIME parts read in one message, nested ones included. */
	maxParts: 64,
	/** Nesting of multipart and attached messages. */
	maxDepth: 6,
	/** Text lines kept from one message. */
	maxLines: 2000
};

export type MimePart = {
	contentType: string;
	charset: string | null;
	filename: string | null;
	disposition: 'attachment' | 'inline' | null;
	body: Uint8Array;
};

export type EmailReceiptText = {
	lines: string[];
	/** Where the text came from: a PDF attachment, the HTML body or the plain-text body. */
	source: 'pdf' | 'html' | 'text';
	/** PDF pages, when the text came from a PDF attachment. */
	pages?: number;
};

// ---------------------------------------------------------------- bytes and text

const latin1 = (bytes: Uint8Array) => {
	let text = '';
	for (let index = 0; index < bytes.length; index += 8192) text += String.fromCharCode(...bytes.subarray(index, index + 8192));
	return text;
};

/** Text in the declared charset; UTF-8 when unknown, Windows-1252 when UTF-8 does not fit. */
export function decodeText(bytes: Uint8Array, charset: string | null = null): string {
	const label = (charset ?? '').trim().toLowerCase().replace(/^"|"$/gu, '');
	if (label && label !== 'utf-8' && label !== 'utf8' && label !== 'us-ascii') {
		try {
			return new TextDecoder(label).decode(bytes);
		} catch { /* unknown label: try UTF-8 below */ }
	}
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch {
		return new TextDecoder('windows-1252').decode(bytes);
	}
}

function decodeBase64(text: string): Uint8Array {
	return new Uint8Array(Buffer.from(text.replace(/[^A-Za-z0-9+/=]/gu, ''), 'base64'));
}

function decodeQuotedPrintable(raw: Uint8Array): Uint8Array {
	const text = latin1(raw).replace(/=\r?\n/gu, '');
	const out: number[] = [];
	for (let index = 0; index < text.length; index++) {
		const char = text[index];
		if (char === '=' && /^[0-9A-Fa-f]{2}$/u.test(text.slice(index + 1, index + 3))) {
			out.push(parseInt(text.slice(index + 1, index + 3), 16));
			index += 2;
		} else out.push(char.charCodeAt(0) & 0xff);
	}
	return new Uint8Array(out);
}

/** RFC 2047 encoded words in headers ("=?UTF-8?B?...?=", "=?ISO-8859-1?Q?...?="). */
export function decodeHeaderWords(value: string): string {
	return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(?:\s+(?==\?))?/gu, (_, charset: string, encoding: string, data: string) => {
		const bytes = encoding.toUpperCase() === 'B'
			? decodeBase64(data)
			: decodeQuotedPrintable(new Uint8Array(Buffer.from(data.replace(/_/gu, ' '), 'latin1')));
		return decodeText(bytes, charset);
	});
}

// ---------------------------------------------------------------- MIME

type Headers = Map<string, string>;

function splitHeaders(raw: Uint8Array): { headers: Headers; body: Uint8Array } {
	const text = latin1(raw.subarray(0, Math.min(raw.length, 256 * 1024)));
	// A part without headers starts with the empty line.
	const bare = text.match(/^\r?\n/u);
	if (bare) return { headers: new Map(), body: raw.subarray(bare[0].length) };
	const end = text.search(/\r?\n\r?\n/u);
	const headerText = end === -1 ? text : text.slice(0, end);
	const bodyStart = end === -1 ? raw.length : end + (text.slice(end).match(/^\r?\n\r?\n/u)?.[0].length ?? 2);
	const headers: Headers = new Map();
	// Folded header lines continue with leading white space.
	for (const line of headerText.replace(/\r?\n[ \t]+/gu, ' ').split(/\r?\n/u)) {
		const colon = line.indexOf(':');
		if (colon <= 0) continue;
		const name = line.slice(0, colon).trim().toLowerCase();
		if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
	}
	return { headers, body: raw.subarray(bodyStart) };
}

/** A header parameter: boundary="abc", charset=utf-8, filename*=UTF-8''r%C3%A9.pdf. */
function headerParam(value: string, name: string): string | null {
	const extended = value.match(new RegExp(String.raw`(?:^|;)\s*${name}\*=([^']*)'[^']*'([^;]+)`, 'iu'));
	if (extended) {
		try {
			return decodeText(new Uint8Array(Buffer.from(decodeURIComponent(extended[2].trim()), 'latin1')), extended[1] || 'utf-8');
		} catch { /* fall through to the plain parameter */ }
	}
	const plain = value.match(new RegExp(String.raw`(?:^|;)\s*${name}\s*=\s*(?:"([^"]*)"|([^;\s]+))`, 'iu'));
	const found = plain ? plain[1] ?? plain[2] : null;
	return found === null ? null : decodeHeaderWords(found);
}

function decodeBody(body: Uint8Array, encoding: string): Uint8Array {
	switch (encoding.trim().toLowerCase()) {
		case 'base64': return decodeBase64(latin1(body));
		case 'quoted-printable': return decodeQuotedPrintable(body);
		default: return body;
	}
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from: number): number {
	outer: for (let index = from; index <= haystack.length - needle.length; index++) {
		for (let offset = 0; offset < needle.length; offset++) if (haystack[index + offset] !== needle[offset]) continue outer;
		return index;
	}
	return -1;
}

/** The bodies between "--boundary" lines, without the preamble and epilogue. */
function splitMultipart(body: Uint8Array, boundary: string): Uint8Array[] {
	const marker = new Uint8Array(Buffer.from(`--${boundary}`, 'latin1'));
	const parts: Uint8Array[] = [];
	let at = indexOfBytes(body, marker, 0);
	while (at !== -1) {
		let start = at + marker.length;
		// "--boundary--" closes the message.
		if (body[start] === 0x2d && body[start + 1] === 0x2d) break;
		while (start < body.length && body[start] !== 0x0a) start++;
		start++;
		const next = indexOfBytes(body, marker, start);
		if (next === -1) break;
		let end = next;
		if (body[end - 1] === 0x0a) end--;
		if (body[end - 1] === 0x0d) end--;
		parts.push(body.subarray(start, Math.max(start, end)));
		at = next;
	}
	return parts;
}

/** Leaf parts of a MIME message in their order, attached messages included. */
export function parseMime(raw: Uint8Array): MimePart[] {
	const parts: MimePart[] = [];
	const walk = (bytes: Uint8Array, depth: number) => {
		if (depth > EMAIL_LIMITS.maxDepth) throw new EmailReceiptError('email_failed', 'nested too deep');
		const { headers, body } = splitHeaders(bytes);
		const typeHeader = headers.get('content-type') ?? 'text/plain';
		const contentType = typeHeader.split(';')[0].trim().toLowerCase() || 'text/plain';
		const decoded = decodeBody(body, headers.get('content-transfer-encoding') ?? '7bit');
		if (contentType.startsWith('multipart/')) {
			const boundary = headerParam(typeHeader, 'boundary');
			if (!boundary) throw new EmailReceiptError('email_failed', 'multipart without boundary');
			for (const child of splitMultipart(decoded, boundary)) walk(child, depth + 1);
			return;
		}
		if (contentType === 'message/rfc822') { walk(decoded, depth + 1); return; }
		if (parts.length >= EMAIL_LIMITS.maxParts) throw new EmailReceiptError('email_failed', 'too many parts');
		const dispositionHeader = headers.get('content-disposition') ?? '';
		const disposition = /^\s*attachment/iu.test(dispositionHeader) ? 'attachment' : /^\s*inline/iu.test(dispositionHeader) ? 'inline' : null;
		parts.push({
			contentType,
			charset: headerParam(typeHeader, 'charset'),
			filename: headerParam(dispositionHeader, 'filename') ?? headerParam(typeHeader, 'name'),
			disposition,
			body: decoded
		});
	};
	walk(raw, 0);
	return parts;
}

// ---------------------------------------------------------------- HTML

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', pound: '£', copy: '©', reg: '®', deg: '°',
	eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô', ucirc: 'û', ugrave: 'ù',
	icirc: 'î', iuml: 'ï', auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß', Eacute: 'É', Egrave: 'È', Agrave: 'À', Ccedil: 'Ç',
	Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', oacute: 'ó', Oacute: 'Ó', times: '×', middot: '·', ndash: '–', mdash: '—', hellip: '…',
	laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', shy: ''
};

// Accented letters: &eacute; &Eacute; &ocirc; &Ouml; ... in both cases.
for (const [mark, sign] of [['acute', '\u0301'], ['grave', '\u0300'], ['circ', '\u0302'], ['uml', '\u0308'], ['tilde', '\u0303'], ['cedil', '\u0327'], ['ring', '\u030a']]) {
	for (const letter of 'aeiouycnAEIOUYCN') {
		const char = `${letter}${sign}`.normalize('NFC');
		if (char.length === 1) NAMED_ENTITIES[`${letter}${mark}`] ??= char;
	}
}

export function decodeEntities(text: string): string {
	return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,15});/giu, (whole, entity: string) => {
		if (entity[0] === '#') {
			const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
		}
		return NAMED_ENTITIES[entity] ?? whole;
	});
}

/**
 * Plain text lines of an HTML document, laid out like pdftotext prints a receipt:
 * one line per row or paragraph, table cells separated by wide gaps so that the
 * amount stays at the end of the line. No tag is interpreted beyond its name.
 */
export function htmlToTextLines(html: string): string[] {
	const text = html
		// Content that is never shown as text: removed whole, never run or loaded.
		.replace(/<!--[\s\S]*?-->/gu, ' ')
		.replace(/<!\[CDATA\[[\s\S]*?\]\]>/gu, ' ')
		.replace(/<(script|style|head|title|noscript|template|svg|math|iframe|object|embed|video|audio|canvas|select|button)\b[\s\S]*?<\/\1\s*>/giu, ' ')
		.replace(/<(?:script|style|link|meta|img|iframe|object|embed|source|base|input)\b[^>]*>/giu, ' ')
		// Layout to line breaks and column gaps.
		.replace(/<br\s*\/?>/giu, '\n')
		.replace(/<\/(?:td|th)\s*>/giu, '    ')
		.replace(/<\/?(?:tr|p|div|li|ul|ol|table|thead|tbody|tfoot|h[1-6]|section|article|header|footer|blockquote|pre|hr|center|dt|dd|caption)\b[^>]*>/giu, '\n')
		.replace(/<[^>]*>/gu, ' ');
	return decodeEntities(text)
		.replace(/\u00a0/gu, ' ')
		.split(/\r?\n/u)
		.map(line => line.replace(/[ \t]+$/u, '').replace(/^[ \t]+/u, ''))
		.filter(line => /\S/u.test(line))
		.slice(0, EMAIL_LIMITS.maxLines);
}

function plainTextLines(text: string): string[] {
	return text.split(/\r?\n/u).map(line => line.replace(/\s+$/u, '')).filter(line => /\S/u.test(line)).slice(0, EMAIL_LIMITS.maxLines);
}

// ---------------------------------------------------------------- detection

const head = (bytes: Uint8Array, size = 4096) => latin1(bytes.subarray(0, Math.min(bytes.length, size)));

/** A saved e-mail: RFC 822 header lines first, with at least one typical mail header. */
export function isEmail(bytes: Uint8Array): boolean {
	const start = head(bytes).replace(/^\uFEFF|^\xEF\xBB\xBF/u, '');
	const block = start.split(/\r?\n\r?\n/u)[0];
	if (!/^[A-Za-z][A-Za-z0-9-]*:/u.test(block)) return false;
	const names = [...block.matchAll(/^([A-Za-z][A-Za-z0-9-]*):/gmu)].map(match => match[1].toLowerCase());
	return names.some(name => ['from', 'mime-version', 'subject', 'date', 'message-id', 'content-type', 'to'].includes(name))
		&& names.filter(name => ['from', 'to', 'subject', 'date', 'mime-version', 'message-id'].includes(name)).length >= 2;
}

/** An HTML page: a doctype or an <html>, <body> or <table> tag near the start. */
export function isHtml(bytes: Uint8Array): boolean {
	const start = head(bytes, 2048).replace(/^\uFEFF|^\xEF\xBB\xBF/u, '').trimStart().toLowerCase();
	return /^<!doctype html|^<html\b|^<\?xml[^>]*>\s*<html\b|^<(?:meta|head|body|table|div)\b/u.test(start);
}

// ---------------------------------------------------------------- receipt text

type PdfReader = (bytes: Uint8Array) => Promise<PdfTextResult>;

const isPdfPart = (part: MimePart) =>
	part.contentType === 'application/pdf' || /\.pdf$/iu.test(part.filename ?? '') || (part.contentType === 'application/octet-stream' && isPdf(part.body));

/**
 * Text lines of the receipt in an .eml or .html file. In a message a PDF
 * attachment wins (its text layer is exact), then the HTML body, then the plain
 * text body. Throws EmailReceiptError, or PdfTextError from the PDF reader.
 */
export async function extractEmailReceipt(bytes: Uint8Array, kind: 'email' | 'html', readPdf: PdfReader = extractPdfText): Promise<EmailReceiptText> {
	if (!bytes.length || bytes.length > EMAIL_LIMITS.maxBytes) throw new EmailReceiptError('email_failed', 'invalid size');
	if (kind === 'html') {
		const lines = htmlToTextLines(decodeText(bytes, head(bytes, 2048).match(/<meta[^>]+charset=["']?([\w-]+)/iu)?.[1] ?? null));
		if (!lines.length) throw new EmailReceiptError('email_no_receipt');
		return { lines, source: 'html' };
	}
	const parts = parseMime(bytes);
	const pdfs = parts.filter(part => isPdfPart(part) && isPdf(part.body));
	for (const pdf of pdfs) {
		const text = await readPdf(pdf.body);
		if (text.lines.length) return { lines: text.lines.slice(0, EMAIL_LIMITS.maxLines), source: 'pdf', pages: text.pages };
	}
	const body = (type: string) => parts.filter(part => part.contentType === type && part.disposition !== 'attachment');
	for (const part of body('text/html')) {
		const lines = htmlToTextLines(decodeText(part.body, part.charset));
		if (lines.length) return { lines, source: 'html' };
	}
	for (const part of body('text/plain')) {
		const lines = plainTextLines(decodeText(part.body, part.charset));
		if (lines.length) return { lines, source: 'text' };
	}
	throw new EmailReceiptError('email_no_receipt');
}
