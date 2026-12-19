// Purchase history from a data-portability export (GDPR art. 20): a CSV or JSON
// file the person received from a shop or loyalty programme. Everything here runs
// in the browser: the file is read locally, the person maps its columns, sees a
// preview, and only then are the receipts saved through the normal receipts API
// (which scopes them to the signed-in user). No address in the file is opened.

import { duplicateOf } from './batchImport';
import type { EditableReceipt, StoredReceipt } from './scanDraft';

export const MAX_PORTABLE_BYTES = 8 * 1024 * 1024;
export const MAX_PORTABLE_ROWS = 20_000;
/** Same limit as the receipts API. */
export const MAX_RECEIPT_ITEMS = 100;

export const PORTABLE_FIELDS = ['date', 'time', 'store', 'receiptNumber', 'name', 'quantity', 'unitPrice', 'lineTotal', 'discount', 'currency', 'unit', 'barcode'] as const;
export type PortableField = (typeof PORTABLE_FIELDS)[number];
/** Column name per field ('' = not mapped). */
export type PortableMapping = Record<PortableField, string>;

export type PortableTable = { format: 'csv' | 'json'; columns: string[]; rows: Record<string, string>[]; truncated: boolean };

export class PortabilityError extends Error {
	constructor(readonly code: 'too_large' | 'unreadable' | 'empty') { super(code); }
}

// ---------------------------------------------------------------- reading files

function detectDelimiter(firstLine: string): string {
	const counts = [';', ',', '\t', '|'].map(delimiter => {
		let count = 0;
		let quoted = false;
		for (const char of firstLine) {
			if (char === '"') quoted = !quoted;
			else if (!quoted && char === delimiter) count++;
		}
		return { delimiter, count };
	});
	return counts.sort((a, b) => b.count - a.count)[0].count ? counts[0].delimiter : ',';
}

/** RFC 4180 CSV (quotes, doubled quotes, line breaks inside quotes); ; , tab or | separated. */
export function parseCsv(text: string): string[][] {
	const source = text.replace(/^\uFEFF/u, '');
	const delimiter = detectDelimiter(source.split(/\r?\n/u).find(line => line.trim()) ?? '');
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	for (let index = 0; index < source.length; index++) {
		const char = source[index];
		if (quoted) {
			if (char === '"' && source[index + 1] === '"') { cell += '"'; index++; }
			else if (char === '"') quoted = false;
			else cell += char;
		} else if (char === '"' && !cell.trim()) { quoted = true; cell = ''; }
		else if (char === delimiter) { row.push(cell); cell = ''; }
		else if (char === '\n' || char === '\r') {
			if (char === '\r' && source[index + 1] === '\n') index++;
			row.push(cell); cell = '';
			if (row.some(value => value.trim())) rows.push(row);
			row = [];
		} else cell += char;
	}
	row.push(cell);
	if (row.some(value => value.trim())) rows.push(row);
	return rows.map(values => values.map(value => value.trim()));
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isRecord = (value: Json | undefined): value is { [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRecordArray = (value: Json | undefined): value is { [key: string]: Json }[] => Array.isArray(value) && value.length > 0 && value.every(isRecord);
const PREFERRED_LISTS = /^(?:receipts?|transactions?|purchases?|tickets?|orders?|paragony|zakupy|achats|einkaeufe|einkäufe|bons?|data|items?)$/iu;

/** Scalar fields of an object as dotted paths ("store.name"), arrays of objects left out. */
function flatten(value: { [key: string]: Json }, prefix = '', into: Record<string, string> = {}): Record<string, string> {
	for (const [key, child] of Object.entries(value)) {
		const path = prefix ? `${prefix}.${key}` : key;
		if (isRecord(child)) flatten(child, path, into);
		else if (Array.isArray(child)) { if (!isRecordArray(child)) into[path] = child.filter(item => !isRecord(item) && !Array.isArray(item)).map(String).join(', '); }
		else if (child !== null) into[path] = String(child);
	}
	return into;
}

/** The list of receipts (or lines) in a JSON export. */
function recordList(value: Json): { [key: string]: Json }[] {
	if (isRecordArray(value)) return value;
	if (!isRecord(value)) return [];
	const lists = Object.entries(value).filter(([, child]) => isRecordArray(child) || isRecord(child));
	const preferred = lists.find(([key, child]) => PREFERRED_LISTS.test(key) && isRecordArray(child)) ?? lists.find(([, child]) => isRecordArray(child));
	if (preferred) return preferred[1] as { [key: string]: Json }[];
	for (const [, child] of lists) {
		const found = recordList(child);
		if (found.length) return found;
	}
	return [];
}

/** One row per receipt line: a receipt's own fields are repeated on each of its lines. */
function jsonRows(value: Json): Record<string, string>[] {
	const rows: Record<string, string>[] = [];
	for (const record of recordList(value)) {
		const own = flatten(record);
		const nested = Object.entries(record).find(([, child]) => isRecordArray(child));
		if (!nested) { rows.push(own); continue; }
		const [key, lines] = nested as [string, { [key: string]: Json }[]];
		for (const line of lines) rows.push({ ...own, ...flatten(line, key) });
	}
	return rows;
}

/** Reads an export file's text as a table of string cells. */
export function readPortableFile(text: string, fileName = ''): PortableTable {
	if (text.length > MAX_PORTABLE_BYTES) throw new PortabilityError('too_large');
	const trimmed = text.replace(/^\uFEFF/u, '').trim();
	if (!trimmed) throw new PortabilityError('empty');
	const json = /\.json$/iu.test(fileName) || /^[[{]/u.test(trimmed);
	let rows: Record<string, string>[];
	let format: PortableTable['format'];
	if (json) {
		let value: Json;
		try { value = JSON.parse(trimmed) as Json; } catch { throw new PortabilityError('unreadable'); }
		rows = jsonRows(value);
		format = 'json';
	} else {
		const [header, ...body] = parseCsv(trimmed);
		if (!header || header.length < 2) throw new PortabilityError('unreadable');
		const names = header.map((name, index) => name || `#${index + 1}`);
		rows = body.map(values => Object.fromEntries(names.map((name, index) => [name, values[index] ?? ''])));
		format = 'csv';
	}
	if (!rows.length) throw new PortabilityError('empty');
	const columns = [...new Set(rows.slice(0, 500).flatMap(row => Object.keys(row)))];
	return { format, columns, rows: rows.slice(0, MAX_PORTABLE_ROWS), truncated: rows.length > MAX_PORTABLE_ROWS };
}

// ---------------------------------------------------------------- column mapping

const fold = (value: string) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en').replace(/ß/gu, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Header words in Polish, French, English and German (folded: no accents, lower case).
const KEYWORDS: Record<PortableField, string[]> = {
	date: ['data zakupu', 'data transakcji', 'data', 'date d achat', 'date', 'purchase date', 'transaction date', 'datum', 'kaufdatum', 'einkaufsdatum', 'day', 'jour', 'dzien'],
	time: ['godzina', 'czas', 'time', 'heure', 'uhrzeit', 'zeit'],
	store: ['nazwa sklepu', 'sklep', 'store', 'shop', 'magasin', 'enseigne', 'markt', 'filiale', 'geschaft', 'retailer', 'merchant', 'store name', 'point de vente'],
	receiptNumber: ['numer paragonu', 'nr paragonu', 'paragon', 'receipt number', 'receipt id', 'receipt', 'ticket', 'numero de ticket', 'numero ticket', 'bon', 'bonnummer', 'beleg', 'belegnummer', 'transaction id', 'transaction'],
	name: ['nazwa produktu', 'nazwa', 'produkt', 'artykul', 'towar', 'name', 'product', 'product name', 'item', 'description', 'libelle', 'article', 'produit', 'designation', 'bezeichnung', 'artikel', 'artikelname'],
	quantity: ['ilosc', 'liczba', 'qty', 'quantity', 'quantite', 'qte', 'menge', 'anzahl'],
	unitPrice: ['cena jednostkowa', 'cena za sztuke', 'cena', 'unit price', 'price', 'prix unitaire', 'prix', 'einzelpreis', 'stuckpreis', 'preis'],
	lineTotal: ['wartosc', 'kwota', 'do zaplaty', 'suma', 'line total', 'total', 'amount', 'montant', 'total ligne', 'betrag', 'gesamt', 'gesamtpreis', 'summe', 'value', 'paid'],
	discount: ['wartosc rabatu', 'rabat', 'upust', 'promocja', 'discount', 'remise', 'reduction', 'rabatt', 'nachlass', 'savings'],
	currency: ['waluta', 'currency', 'devise', 'monnaie', 'wahrung'],
	unit: ['jednostka', 'jm', 'unit', 'unite', 'einheit'],
	barcode: ['ean', 'gtin', 'barcode', 'kod kreskowy', 'kod ean', 'code barre', 'code ean', 'strichcode']
};

function score(field: PortableField, column: string): number {
	const folded = fold(column);
	const last = fold(column.split('.').pop() ?? column);
	let best = 0;
	for (const keyword of KEYWORDS[field]) {
		for (const candidate of [folded, last]) {
			if (candidate === keyword) best = Math.max(best, 100 + keyword.length);
			else if (` ${candidate} `.includes(` ${keyword} `)) best = Math.max(best, keyword.length + (candidate === last ? 1 : 0));
		}
	}
	return best;
}

export const emptyMapping = (): PortableMapping => Object.fromEntries(PORTABLE_FIELDS.map(field => [field, ''])) as PortableMapping;

/** A first guess from the column names; the person can change every field. */
export function guessMapping(columns: string[]): PortableMapping {
	const mapping = emptyMapping();
	const pairs = PORTABLE_FIELDS.flatMap(field => columns.map(column => ({ field, column, score: score(field, column) })))
		.filter(pair => pair.score > 0)
		.sort((a, b) => b.score - a.score || PORTABLE_FIELDS.indexOf(a.field) - PORTABLE_FIELDS.indexOf(b.field));
	const used = new Set<string>();
	for (const pair of pairs) {
		if (mapping[pair.field] || used.has(pair.column)) continue;
		mapping[pair.field] = pair.column;
		used.add(pair.column);
	}
	return mapping;
}

/** Fields that must be mapped before a preview can be built. */
export function missingFields(mapping: PortableMapping): PortableField[] {
	const missing: PortableField[] = [];
	if (!mapping.date) missing.push('date');
	if (!mapping.name) missing.push('name');
	if (!mapping.unitPrice && !mapping.lineTotal) missing.push('lineTotal');
	return missing;
}

// ---------------------------------------------------------------- values

/** "1 234,56 zł", "1,234.56", "€3,49", "-0,50" -> number; null when not a number. */
export function parseAmount(value: string | undefined): number | null {
	if (!value) return null;
	let text = value.replace(/[\s\u00a0\u202f']/gu, '').replace(/[^\d,.\-−]/gu, '').replace(/−/gu, '-');
	if (!/\d/u.test(text)) return null;
	const comma = text.lastIndexOf(',');
	const dot = text.lastIndexOf('.');
	if (comma >= 0 && dot >= 0) text = comma > dot ? text.replace(/\./gu, '').replace(',', '.') : text.replace(/,/gu, '');
	else if (comma >= 0) text = (text.match(/,/gu)!.length > 1 ? text.replace(/,(?=.*,)/gu, '') : text).replace(',', '.');
	else if ((text.match(/\./gu) ?? []).length > 1) text = text.replace(/\.(?=.*\.)/gu, '');
	const number = Number(text);
	return Number.isFinite(number) ? number : null;
}

const UNIT_WORD = /^(kg|g|l|ml|szt|pcs|pc|st|stk|stuck|piece|pieces|unite|u)\.?$/iu;

/** "2", "0,456 kg", "3 szt." -> quantity and unit. */
export function parseQuantity(value: string | undefined): { quantity: number; unit: string | null } | null {
	if (!value || !value.trim()) return { quantity: 1, unit: null };
	const match = value.trim().match(/^([\d\s.,]+)\s*([\p{L}.]*)$/u);
	if (!match) return null;
	const quantity = parseAmount(match[1]);
	if (quantity === null || quantity <= 0) return null;
	const unit = match[2] && UNIT_WORD.test(fold(match[2])) ? fold(match[2]).replace(/\.$/u, '') : null;
	return { quantity, unit };
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * Date and time of a purchase. ISO dates, and day-first dates (18.12.2026,
 * 18/12/2026, 18-12-2026) as used in Poland, France and Germany; a time may follow.
 */
export function parseDateTime(dateText: string | undefined, timeText?: string): { date: string; time: string } | null {
	const text = (dateText ?? '').trim();
	let year: number, month: number, day: number;
	let rest = '';
	let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(.*))?$/u);
	if (match) { [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]; rest = match[4] ?? ''; }
	else if ((match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?:[T\s,]+(.*))?$/u))) {
		[day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
		if (year < 100) year += 2000;
		rest = match[4] ?? '';
	} else return null;
	const probe = new Date(year, month - 1, day);
	if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null;
	const clock = (timeText?.trim() || rest).match(/^(\d{1,2})[:.h](\d{2})/u);
	const hour = clock ? Number(clock[1]) : 12;
	const minute = clock ? Number(clock[2]) : 0;
	if (hour > 23 || minute > 59) return null;
	return { date: `${year}-${pad(month)}-${pad(day)}`, time: clock ? `${pad(hour)}:${pad(minute)}` : '' };
}

function parseCurrency(value: string | undefined): 'PLN' | 'EUR' | string | null {
	const text = (value ?? '').trim();
	if (!text) return null;
	if (/(?:^|[^\p{L}])(?:pln|zł|zl)(?:$|[^\p{L}])/iu.test(text)) return 'PLN';
	if (/€|(?:^|[^\p{L}])eur(?:o|os)?(?:$|[^\p{L}])/iu.test(text)) return 'EUR';
	const code = text.match(/^[A-Za-z]{3}$/u);
	return code ? code[0].toUpperCase() : null;
}

// ---------------------------------------------------------------- preview

export type PortableItem = { name: string; quantity: number; price: number; discount: number; unit: string | null; barcode: string | null };
export type PortableReceipt = {
	key: string;
	storeName: string | null;
	receiptNumber: string | null;
	date: string;
	time: string;
	purchasedAt: number;
	currency: 'PLN' | 'EUR';
	items: PortableItem[];
	/** Paid in total (prices after discounts). */
	total: number;
	/** A receipt the user already saved, when this one repeats it. */
	duplicateOf: string | null;
	/** Rows of the file (1 = first row after the header). */
	rows: number[];
};
export type SkipReason = 'date' | 'name' | 'price' | 'quantity' | 'currency' | 'too_many_items';
export type PortablePreview = { receipts: PortableReceipt[]; skipped: { row: number; reason: SkipReason }[]; itemCount: number };

const roundMoney = (value: number) => Math.round(value * 100) / 100;

/** Groups the mapped rows into receipts (by number, or by store, date and time) for the preview. */
export function buildPreview(table: PortableTable, mapping: PortableMapping, options: { fallbackCurrency: 'PLN' | 'EUR'; stored?: StoredReceipt[] }): PortablePreview {
	const cell = (row: Record<string, string>, field: PortableField) => mapping[field] ? (row[mapping[field]] ?? '').trim() : '';
	const skipped: PortablePreview['skipped'] = [];
	const groups = new Map<string, PortableReceipt>();
	table.rows.forEach((row, index) => {
		const rowNumber = index + 1;
		const when = parseDateTime(cell(row, 'date'), cell(row, 'time'));
		if (!when) return skipped.push({ row: rowNumber, reason: 'date' });
		const name = cell(row, 'name').replace(/\s+/gu, ' ').slice(0, 160);
		if (!name) return skipped.push({ row: rowNumber, reason: 'name' });
		const amount = parseQuantity(cell(row, 'quantity'));
		if (!amount || amount.quantity > 10_000) return skipped.push({ row: rowNumber, reason: 'quantity' });
		const currency = parseCurrency(cell(row, 'currency')) ?? parseCurrency(cell(row, 'lineTotal')) ?? parseCurrency(cell(row, 'unitPrice')) ?? options.fallbackCurrency;
		if (currency !== 'PLN' && currency !== 'EUR') return skipped.push({ row: rowNumber, reason: 'currency' });
		const discount = Math.abs(parseAmount(cell(row, 'discount')) ?? 0);
		const lineTotal = parseAmount(cell(row, 'lineTotal'));
		const unitPrice = parseAmount(cell(row, 'unitPrice'));
		// `lineTotal` is what was paid for the line; the API takes the price before the discount.
		const price = lineTotal !== null ? roundMoney(lineTotal + discount) : unitPrice !== null ? roundMoney(unitPrice * amount.quantity) : null;
		if (price === null || price < 0 || price > 100_000 || discount > price) return skipped.push({ row: rowNumber, reason: 'price' });
		const storeName = cell(row, 'store').slice(0, 100) || null;
		const receiptNumber = cell(row, 'receiptNumber').slice(0, 64) || null;
		const key = receiptNumber ? `n:${receiptNumber}|${when.date}|${storeName ?? ''}` : `t:${when.date}|${when.time}|${storeName ?? ''}`;
		let receipt = groups.get(key);
		if (!receipt) {
			receipt = {
				key, storeName, receiptNumber, date: when.date, time: when.time, currency, items: [], total: 0, duplicateOf: null, rows: [],
				purchasedAt: new Date(`${when.date}T${when.time || '12:00'}`).getTime()
			};
			groups.set(key, receipt);
		}
		const unit = cell(row, 'unit') || amount.unit;
		const barcode = cell(row, 'barcode').replace(/\s+/gu, '');
		receipt.items.push({ name, quantity: amount.quantity, price, discount: roundMoney(discount), unit: unit ? unit.slice(0, 20) : null, barcode: /^\d{8,14}$/u.test(barcode) ? barcode : null });
		receipt.total = roundMoney(receipt.total + price - discount);
		receipt.rows.push(rowNumber);
	});
	const receipts: PortableReceipt[] = [];
	for (const receipt of groups.values()) {
		if (receipt.items.length > MAX_RECEIPT_ITEMS) {
			for (const row of receipt.rows) skipped.push({ row, reason: 'too_many_items' });
			continue;
		}
		const asDraft = { storeName: receipt.storeName ?? '', date: receipt.date, time: receipt.time, receiptNumber: receipt.receiptNumber ?? '', currency: receipt.currency, total: receipt.total, lines: [] } as unknown as EditableReceipt;
		receipt.duplicateOf = duplicateOf(asDraft, options.stored ?? [])?.id ?? null;
		receipts.push(receipt);
	}
	skipped.sort((a, b) => a.row - b.row);
	receipts.sort((a, b) => a.purchasedAt - b.purchasedAt);
	return { receipts, skipped, itemCount: receipts.reduce((sum, receipt) => sum + receipt.items.length, 0) };
}

/**
 * The same receipt from the same export always gets the same request id, so
 * importing a file twice saves nothing the second time.
 */
export async function importRequestId(receipt: PortableReceipt): Promise<string> {
	const canonical = JSON.stringify([receipt.date, receipt.time, receipt.storeName, receipt.receiptNumber, receipt.currency, receipt.items.map(item => [item.name, item.quantity, item.price, item.discount])]);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
	return `import:${[...digest.slice(0, 20)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Body for POST /api/shopping-hub/receipts. */
export async function portablePayload(receipt: PortableReceipt) {
	return {
		clientRequestId: await importRequestId(receipt),
		source: 'import' as const,
		storeName: receipt.storeName,
		receiptNumber: receipt.receiptNumber,
		purchasedAt: receipt.purchasedAt,
		currency: receipt.currency,
		items: receipt.items.map(item => ({ name: item.name, quantity: item.quantity, price: item.price, discount: item.discount, unit: item.unit, barcode: item.barcode }))
	};
}
