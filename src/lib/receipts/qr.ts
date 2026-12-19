// Local reader of receipt QR payloads. It only looks at the decoded text: no
// network requests, and a URL found in a QR code is never opened or fetched.
// Only its host name is compared with a fixed list of store chains.
//
// Polish online cash registers may print a QR code with the data of the whole
// receipt: the register's unique number, the seller's NIP, the sale date, the
// receipt number, the gross total, the tax total and the payment forms. The
// layout differs between register makers, so both labelled payloads
// ("NIP=...;NUK=...") and plain separated fields are accepted.
import { findPurchaseDate, keyText, parseAmount, type ReceiptCountry } from './common';

export type ReceiptQrPolishFiscal = {
	kind: 'pl_fiscal';
	country: 'PL';
	currency: 'PLN';
	/** Seller NIP as printed (10 digits); a hint only, kept even with a wrong check digit. */
	nip: string | null;
	/** Whether the NIP check digit is right (OCR or print errors do not reject the receipt). */
	nipValid: boolean;
	/** Unique number of the cash register, e.g. "ABC 12345678". */
	cashRegisterId: string | null;
	receiptNumber: string | null;
	/** Local 'YYYY-MM-DDTHH:MM' or 'YYYY-MM-DD'. */
	purchasedAt: string | null;
	total: number | null;
	taxTotal: number | null;
	payments: string[];
};

export type ReceiptQrStoreLink = {
	kind: 'store_link';
	/** Host name only: the path may hold a transaction token and is not kept. */
	host: string;
	storeChain: string | null;
	country: ReceiptCountry | null;
};

export type ReceiptQrProduct = { kind: 'product_ean'; barcode: string };
export type ReceiptQrUnknown = { kind: 'unknown' };

export type ReceiptQrResult = ReceiptQrPolishFiscal | ReceiptQrStoreLink | ReceiptQrProduct | ReceiptQrUnknown;

/** GS1 check digit of an EAN-8, UPC-A, EAN-13 or GTIN-14 code. */
export function isValidGtin(code: string): boolean {
	if (!/^(?:\d{8}|\d{12,14})$/u.test(code)) return false;
	const digits = [...code].map(Number);
	const check = digits.pop()!;
	const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
	return (10 - (sum % 10)) % 10 === check;
}

/** Ten NIP digits from "PL 123-456-32-18", whatever the check digit; null for another shape. */
export function nipDigits(value: string): string | null {
	const digits = value.replace(/^\s*PL\s*/iu, '').replace(/[-\s]/gu, '');
	return /^\d{10}$/u.test(digits) ? digits : null;
}

/** Polish tax id with a valid check digit ("1234563218", "PL 123-456-32-18"). */
export function normalizeNip(value: string): string | null {
	const digits = nipDigits(value);
	if (!digits) return null;
	const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
	const sum = weights.reduce((total, weight, index) => total + weight * Number(digits[index]), 0);
	return sum % 11 === Number(digits[9]) && sum % 11 !== 10 ? digits : null;
}

type StoreDomain = { domain: string; chain: string; country: ReceiptCountry | null };

// Known receipt / loyalty / e-ticket domains of the chains in stores.ts. The
// country is the country of the domain; a neutral domain falls back to the TLD.
const STORE_DOMAINS: StoreDomain[] = [
	{ domain: 'e.leclerc', chain: 'E.Leclerc', country: 'FR' },
	{ domain: 'leclerc.fr', chain: 'E.Leclerc', country: 'FR' },
	{ domain: 'carrefour.fr', chain: 'Carrefour', country: 'FR' },
	{ domain: 'carrefour.pl', chain: 'Carrefour', country: 'PL' },
	{ domain: 'auchan.fr', chain: 'Auchan', country: 'FR' },
	{ domain: 'auchan.pl', chain: 'Auchan', country: 'PL' },
	{ domain: 'lidl.fr', chain: 'Lidl', country: 'FR' },
	{ domain: 'lidl.pl', chain: 'Lidl', country: 'PL' },
	{ domain: 'lidl.com', chain: 'Lidl', country: null },
	{ domain: 'aldi.fr', chain: 'Aldi', country: 'FR' },
	{ domain: 'aldi.pl', chain: 'Aldi', country: 'PL' },
	{ domain: 'kaufland.fr', chain: 'Kaufland', country: 'FR' },
	{ domain: 'kaufland.pl', chain: 'Kaufland', country: 'PL' },
	{ domain: 'netto.fr', chain: 'Netto', country: 'FR' },
	{ domain: 'netto.pl', chain: 'Netto', country: 'PL' },
	{ domain: 'intermarche.com', chain: 'Intermarché', country: 'FR' },
	{ domain: 'monoprix.fr', chain: 'Monoprix', country: 'FR' },
	{ domain: 'franprix.fr', chain: 'Franprix', country: 'FR' },
	{ domain: 'casino.fr', chain: 'Casino', country: 'FR' },
	{ domain: 'magasins-u.com', chain: 'Super U', country: 'FR' },
	{ domain: 'coursesu.com', chain: 'Super U', country: 'FR' },
	{ domain: 'picard.fr', chain: 'Picard', country: 'FR' },
	{ domain: 'biedronka.pl', chain: 'Biedronka', country: 'PL' },
	{ domain: 'zabka.pl', chain: 'Żabka', country: 'PL' },
	{ domain: 'marketdino.pl', chain: 'Dino', country: 'PL' },
	{ domain: 'stokrotka.pl', chain: 'Stokrotka', country: 'PL' },
	{ domain: 'rossmann.pl', chain: 'Rossmann', country: 'PL' }
];

function tldCountry(host: string): ReceiptCountry | null {
	if (host.endsWith('.pl')) return 'PL';
	if (host.endsWith('.fr')) return 'FR';
	return null;
}

/** Reads the host of an http(s) link without requesting it; null for anything else. */
function linkHost(text: string): string | null {
	const candidate = text.trim();
	if (!/^https?:\/\/\S+$/iu.test(candidate)) return null;
	try {
		const url = new URL(candidate);
		return url.hostname.toLowerCase().replace(/\.$/u, '') || null;
	} catch {
		return null;
	}
}

/** Store hint from a receipt link: "https://mon.e.leclerc/..." gives E.Leclerc in France. */
export function storeFromLink(text: string): ReceiptQrStoreLink | null {
	const host = linkHost(text);
	if (!host) return null;
	const known = STORE_DOMAINS.find(entry => host === entry.domain || host.endsWith(`.${entry.domain}`));
	return { kind: 'store_link', host, storeChain: known?.chain ?? null, country: known?.country ?? tldCountry(host) };
}

const LABELS: Array<[keyof Omit<ReceiptQrPolishFiscal, 'kind' | 'country' | 'currency'>, RegExp]> = [
	['nip', /^(?:NIP|NIPS|NIPSPRZEDAWCY)$/u],
	['cashRegisterId', /^(?:NUK|NRUNIK|NRUNIKATOWY|NUNIK|UNIK|KASA|IDKASY|NRKASY)$/u],
	['receiptNumber', /^(?:NR|NRP|NRPAR|NRPARAGONU|PARAGON|NRDOK|NRWYDRUKU)$/u],
	['purchasedAt', /^(?:DATA|DT|DATE|DATASPRZEDAZY|CZAS)$/u],
	['total', /^(?:BRUTTO|SUMA|SUMABRUTTO|KWOTA|TOTAL|WARTOSC|DOZAPLATY)$/u],
	['taxTotal', /^(?:PTU|VAT|PODATEK|SUMAPTU|KWOTAPTU)$/u],
	['payments', /^(?:PLATNOSC|PLATNOSCI|FP|FORMAPLATNOSCI|FORMYPLATNOSCI)$/u]
];

const CASH_REGISTER_ID = /^[A-Z]{3}\s?\d{8,10}$/u;
const PAYMENT_WORDS = /^(?:GOTOWKA|KARTA|KARTAPLATNICZA|BLIK|PRZELEW|BON|VOUCHER|CZEK|KREDYT|INNA|MOBILNA)$/u;

/** 'YYYY-MM-DD[THH:MM]' from "2026-12-18 17:45", "18.12.2026" or "202612181745". */
function parseDate(value: string): string | null {
	const compact = value.match(/^(20\d{2})(\d{2})(\d{2})(?:T?(\d{2})(\d{2})(?:\d{2})?)?$/u);
	let result: string | null = null;
	if (compact) {
		const [, year, month, day, hour, minute] = compact;
		if (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59)) return null;
		result = hour !== undefined ? `${year}-${month}-${day}T${hour}:${minute}` : `${year}-${month}-${day}`;
	} else if (/\d/u.test(value) && /[-./]/u.test(value)) {
		result = findPurchaseDate([{ text: value }]);
	}
	if (!result) return null;
	// Calendar check: no 30 February.
	const [year, month, day] = result.slice(0, 10).split('-').map(Number);
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? result : null;
}

const amountOf = (value: string) => {
	const amount = parseAmount(value.replace(/\s*(?:PLN|ZL)$/iu, ''));
	return amount !== null && amount >= 0 ? amount : null;
};

const label = (value: string) => keyText(value).replace(/[^A-Z]/gu, '');

/**
 * Polish fiscal receipt data: at least two of NIP, register number, date and total, one
 * of them the NIP or the register number. The NIP check digit is reported, never required.
 */
export function parsePolishFiscalQr(text: string): ReceiptQrPolishFiscal | null {
	if (text.length > 2000 || linkHost(text)) return null;
	const tokens = text.split(/[;|#*\t\r\n]+/u).map(token => token.trim()).filter(Boolean);
	if (tokens.length < 3) return null;
	const result: ReceiptQrPolishFiscal = {
		kind: 'pl_fiscal', country: 'PL', currency: 'PLN', nip: null, nipValid: false,
		cashRegisterId: null, receiptNumber: null, purchasedAt: null, total: null, taxTotal: null, payments: []
	};
	const unlabelled: string[] = [];
	for (const token of tokens) {
		const pair = token.match(/^([\p{L} ._]{1,30})[=:]\s*(.*)$/u);
		const field = pair ? LABELS.find(([, pattern]) => pattern.test(label(pair[1])))?.[0] : undefined;
		if (!pair || !field) { unlabelled.push(token); continue; }
		const value = pair[2].trim();
		if (field === 'nip') result.nip = nipDigits(value) ?? result.nip;
		else if (field === 'cashRegisterId') result.cashRegisterId = value.toUpperCase().slice(0, 20) || null;
		else if (field === 'receiptNumber') result.receiptNumber = /^[\p{L}\p{N}/-]{1,20}$/u.test(value) ? value : null;
		else if (field === 'purchasedAt') result.purchasedAt = parseDate(value);
		else if (field === 'total') result.total = amountOf(value);
		else if (field === 'taxTotal') result.taxTotal = amountOf(value);
		else result.payments.push(...value.split(/[,/+]+/u).map(word => word.trim()).filter(word => PAYMENT_WORDS.test(label(word))).map(word => word.toLowerCase()));
	}
	// Plain fields: recognised by their shape, amounts in order (gross total, then tax).
	const amounts: number[] = [];
	for (const token of unlabelled) {
		const upper = keyText(token);
		if (!result.nip && nipDigits(token)) result.nip = nipDigits(token);
		else if (!result.cashRegisterId && CASH_REGISTER_ID.test(upper)) result.cashRegisterId = upper;
		else if (!result.purchasedAt && parseDate(token)) result.purchasedAt = parseDate(token);
		else if (amountOf(token) !== null) amounts.push(amountOf(token)!);
		else if (PAYMENT_WORDS.test(label(token))) result.payments.push(token.toLowerCase());
		else if (!result.receiptNumber && /^\d{1,7}(?:\/\d{2,4})?$/u.test(token)) result.receiptNumber = token;
	}
	result.total ??= amounts[0] ?? null;
	result.taxTotal ??= amounts[result.total === amounts[0] ? 1 : 0] ?? null;
	const found = [result.nip, result.cashRegisterId, result.purchasedAt, result.total].filter(value => value !== null).length;
	if (found < 2 || (!result.nip && !result.cashRegisterId)) return null;
	result.nipValid = result.nip !== null && normalizeNip(result.nip) !== null;
	if (result.total !== null && result.taxTotal !== null && result.taxTotal > result.total) result.taxTotal = null;
	return result;
}

/**
 * Classifies the text of a scanned QR or bar code. A product EAN is only a
 * bare 8/12/13/14-digit code with a valid check digit; receipt data, links
 * and long transaction numbers are never returned as an EAN.
 */
export function parseReceiptQr(text: string): ReceiptQrResult {
	const value = text.trim();
	if (!value) return { kind: 'unknown' };
	const link = storeFromLink(value);
	if (link) return link;
	const fiscal = parsePolishFiscalQr(value);
	if (fiscal) return fiscal;
	if (isValidGtin(value)) return { kind: 'product_ean', barcode: value };
	return { kind: 'unknown' };
}

// Lines whose numbers identify the whole receipt or payment, not a product.
const RECEIPT_ID_LINE = /\b(?:NIP|NR|NO|NUMER|NUMMER|TRANS|TRANS-NO|TRANSAKCJI|TRANSACTION|TRANSAKTION\S*|TICKET|KASA|KASJER|KASSE|CAISSE|TERMINAL|TPE|TPV|AUTOR|AUTORISATION|AID|TID|MID|ID|REF|SIRET|SIREN|BON|BON-NR|BELEG|BELEG-NR|RECEIPT|TSE|SIGNATUR|PARAGON|WYDRUK|SKLEP|MAGASIN|FILIALE|STORE|CARTE|KARTA|CARD|SECURITE|UST-?ID\S*|VAT)\b|HTTPS?:|WWW\./u;

/**
 * Digit runs of 8 or more on lines that identify the receipt (transaction,
 * register, card terminal, tax ids, links). They must not be read as an EAN.
 */
export function receiptIdentifiers(lines: Array<{ text: string }>): Set<string> {
	const identifiers = new Set<string>();
	for (const line of lines) {
		const text = keyText(line.text);
		const runs = text.match(/\d{8,}/gu) ?? [];
		for (const run of runs) if (run.length > 14 || RECEIPT_ID_LINE.test(text)) identifiers.add(run);
	}
	return identifiers;
}
