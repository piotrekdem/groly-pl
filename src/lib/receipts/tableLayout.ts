// Receipts printed as records of several lines, usually under a table header
// (Q / DÉSIGNATION / P.U. / MONT. / TVA). Two record shapes:
// - "quantity X code" first: "4X MOI60097 Boisson 1,69 6,76 A" and the rest of
//   the name on the next lines ("Rafraichissante avec Jus") - ARAVIE;
// - name first, then a line that starts with the article code or EAN and holds
//   the amounts: "SSE KELUD SLIM VENTIL" / "3410532200668 479,90 V5" (Castorama),
//   "CREVETTE AMANO 3.5-4CM x6 (2)" / "4061506 4,90 29,40" (Les Jardins de Kervi).
// Every record checks itself: quantity x unit price = amount. From two numbers
// that agree the third is restored, so a misread digit ("91,48" for 21,48, "145"
// for 1,45) is caught. Pure functions on OCR text lines.
import { applyDiscount, cleanName, keyText, makeItem, parseAmount, type ParsedReceiptItem, type ReceiptTextLine } from './common';
import { DEPOSIT, DISCOUNT, LOYALTY_CREDIT, NOT_AN_ITEM, PAYMENT, SUBTOTAL, TAX_LINE } from './keywords';
import { hasName, isTotalLine, lineKey, type ItemsParse } from './items';
import { findPriceColumn, isTableHeader, wordAmount, type PriceColumn } from './priceColumn';
import { roundMoney } from '#lib/shoppingMoney';

/** "4X MOI60097", "12x Mol60978", "1X 3V 19300300", "x M0w02340" (quantity lost): quantity, X, a code with digits. */
const QUANTITY_CODE = /^[^\p{L}\d]{0,2}([0-9Il|]{1,2})?\s?[Xx×K]\s+(?=(?:\S{1,4}\s)?\S*\d)/u;
/** "1XBV19280320": the space after X lost, the code glued to the quantity. */
const QUANTITY_GLUED = /^[^\p{L}\d]{0,2}(\d{1,2})[Xx×](?=[A-Z]{1,3}\d{4})/u;
/** "MOW57204 6,20 6,20": a record whose quantity was cut off, opening with its code (four digits or more). */
const CODE_START = /^[^\p{L}\d]{0,2}(?=\S*\d{4})([A-Z0-9]{5,14})(?=\s)/u;
/** A line opening with an article code or EAN of five to fourteen digits ("2524735", "259.4735"). */
const CODE_LINE = /^[^\p{L}\d]{0,2}((?:[\dIl|]{2,}[.]?)?[\dIl|]{3,14})(?=\s|$)/u;
const codeDigits = (code: string) => code.replace(/[^\dIl|]/gu, '').length;
/** End of a name line that opens a record: a VAT code in brackets "(2)" or a quantity "x6". */
const NAME_END_MARK = /(?:\s[xX×]\s?\d{1,3}|\(\s*\d\s*\)?|\s\d\))\s*$/u;
/** Quantity printed after the name: "x6", "x 10". */
const TRAILING_QUANTITY = /\s[xX×]\s?(\d{1,3})(?=\s*(?:\(\s*\d\s*\)?)?\s*$)/u;
/** Quantity column before the name ("1 SSE KELUD..."), used only under a table header. */
const LEADING_QUANTITY = /^(\d{1,3})\s+(?=\p{L})/u;
/** Amounts inside a record; OCR reads the comma as a colon too ("1:69"). */
const RECORD_AMOUNT = /(?<![\d.,:])-?\d{1,4}[.,:]\d{2}(?![\d.,:]|\d)/gu;
/** Digits of an amount whose comma was lost ("145" for 1,45). */
const BARE_AMOUNT = /(?<![\d.,:])\d{2,5}(?![\d.,:])/gu;
const VAT_TOKEN = /\s+(?:\(\s*\d\s*\)?|[A-G]\b\.?|[“"']?[A-GÀ][.,]?)\s*$/u;

type Shape = 'quantity_code' | 'code_below';

const hasAmount = (text: string) => { RECORD_AMOUNT.lastIndex = 0; const found = RECORD_AMOUNT.test(text); RECORD_AMOUNT.lastIndex = 0; return found; };

/** The code of a code line: with an amount after it, or seven digits or more (an EAN or article number). */
function codeLine(text: string): string | null {
	const match = text.match(CODE_LINE);
	if (!match || /^\d+[.,]\d{2}$/u.test(match[1])) return null;
	return hasAmount(text.slice(match[0].length)) || codeDigits(match[1]) >= 7 ? toDigit(match[1]).replace('.', '') : null;
}
type Record = { lines: number[]; nameLines: number[]; amountLine: number; quantity: number | null; code: string | null; marked?: boolean };

const toDigit = (value: string) => value.replace(/[Il|]/gu, '1');

function parseRecordAmount(token: string): number | null {
	return parseAmount(token.replace(':', ','));
}

/** Which record shape the item lines follow, with how many lines show it; null when neither. */
export function recordShape(lines: ReceiptTextLine[], from: number, to: number): Shape | null {
	let quantityCode = 0, codeBelow = 0;
	for (let index = from; index < to; index++) {
		const text = lines[index].text;
		if (QUANTITY_CODE.test(text) || QUANTITY_GLUED.test(text)) quantityCode++;
		if (codeLine(text)) codeBelow++;
	}
	if (quantityCode >= 3 && quantityCode >= codeBelow) return 'quantity_code';
	if (codeBelow >= 2) return 'code_below';
	return null;
}

/** Item part of the receipt: after the table header (or `startAt`) up to the total. */
function itemRegion(lines: ReceiptTextLine[], startAt: number): { from: number; to: number; header: boolean } {
	let from = startAt, header = false;
	for (let index = startAt; index < Math.min(lines.length, startAt + 25); index++) {
		if (isTableHeader(keyText(lines[index].text))) { from = index + 1; header = true; break; }
	}
	let to = lines.length;
	for (let index = from; index < lines.length; index++) {
		const key = lineKey(lines[index].text);
		if (isTotalLine(key) || PAYMENT.test(key)) { to = index; break; }
	}
	return { from, to, header };
}

const isSkippable = (key: string) => SUBTOTAL.test(key) || TAX_LINE.test(key) || LOYALTY_CREDIT.test(key) || DEPOSIT.test(key) || NOT_AN_ITEM.some(pattern => pattern.test(key));

/** Splits the item region into records of the given shape; discount lines are returned apart. */
function records(lines: ReceiptTextLine[], from: number, to: number, shape: Shape, header: boolean): { records: Record[]; discounts: number[] } {
	const found: Record[] = [];
	const discounts: number[] = [];
	if (shape === 'quantity_code') {
		for (let index = from; index < to; index++) {
			const text = lines[index].text;
			const key = lineKey(text);
			if (DISCOUNT.test(key)) { discounts.push(index); continue; }
			// A quantity-less start needs its amounts on the line ("MOW57204 6,20 6,20"); a name line never has two.
			const counted = text.match(QUANTITY_CODE) ?? text.match(QUANTITY_GLUED);
			const coded = counted || !found.length || (text.match(RECORD_AMOUNT) ?? []).length < 2 ? null : text.match(CODE_START);
			if (counted || coded) {
				const quantity = counted?.[1] ? Number(toDigit(counted[1])) : null;
				const code = coded ? coded[1] : text.slice(counted![0].length).match(/^\S*\d\S*/u)?.[0] ?? null;
				found.push({ lines: [index], nameLines: [index], amountLine: index, quantity: quantity && quantity > 0 ? quantity : null, code });
				continue;
			}
			const current = found[found.length - 1];
			// The rest of the name: up to three lines under the record start.
			if (current && current.lines.length < 4 && !isSkippable(key) && hasName(text)) {
				current.lines.push(index);
				current.nameLines.push(index);
			}
		}
		return { records: found, discounts };
	}
	let current: Record | null = null;
	const close = () => { if (current) found.push(current); current = null; };
	for (let index = from; index < to; index++) {
		const text = lines[index].text;
		const key = lineKey(text);
		if (DISCOUNT.test(key)) { close(); discounts.push(index); continue; }
		if (isSkippable(key) || isTableHeader(keyText(text))) continue;
		const code = codeLine(text);
		if (code) {
			current ??= { lines: [], nameLines: [], amountLine: -1, quantity: null, code: null, marked: false };
			current.lines.push(index);
			current.amountLine = index;
			current.code = code;
			close();
			continue;
		}
		if (!hasName(text)) {
			if (current && hasAmount(text)) current.lines.push(index);
			continue;
		}
		// "Re Une 364,90 V5": a code line whose digits OCR read as letters.
		const beforeAmount = text.slice(0, Math.max(0, text.search(RECORD_AMOUNT)));
		if (current && hasAmount(text) && (beforeAmount.match(/\p{L}/gu)?.length ?? 0) < 8 && !NAME_END_MARK.test(text) && !(header && LEADING_QUANTITY.test(text))) {
			current.lines.push(index);
			continue;
		}
		const leading = header ? text.match(LEADING_QUANTITY) : null;
		const marked = Boolean(leading) || NAME_END_MARK.test(text);
		if (!current || marked || current.nameLines.length >= 3) {
			close();
			const trailing = text.match(TRAILING_QUANTITY);
			const quantity = trailing ? Number(trailing[1]) : leading ? Number(leading[1]) : null;
			current = { lines: [index], nameLines: [index], amountLine: -1, quantity: quantity && quantity > 0 ? quantity : null, code: null, marked };
		} else {
			current.lines.push(index);
			current.nameLines.push(index);
		}
	}
	close();
	// Header lines before the first item and plain text between items: no code, no amount, no mark.
	const priced = (record: Record) => record.code !== null || record.lines.some(line => hasAmount(lines[line].text));
	const first = found.findIndex(priced);
	return { records: found.filter((record, position) => position >= first && first >= 0 && (priced(record) || record.marked)), discounts };
	return { records: found, discounts };
}

/** Same number of digits and one of them different: an OCR slip of one digit. */
function oneDigitApart(a: number, b: number): boolean {
	const x = a.toFixed(2).replace('.', ''), y = b.toFixed(2).replace('.', '');
	if (x.length !== y.length) return false;
	let differences = 0;
	for (let index = 0; index < x.length; index++) if (x[index] !== y[index]) differences++;
	return differences === 1;
}

export type RecordAmounts = { quantity: number; unitPrice: number | null; amount: number | null; arithmetic: 'ok' | 'restored' | 'failed' | null };

/**
 * Quantity, unit price and amount of one record from the numbers read on it:
 * the last amount is the line amount, the one before it the unit price. Checks
 * quantity x unit price = amount and restores what two agreeing numbers imply.
 */
export function resolveRecord(quantity: number | null, amounts: number[], bare: number[]): RecordAmounts {
	const last = amounts.length ? amounts[amounts.length - 1] : null;
	const unit = amounts.length >= 2 ? amounts[amounts.length - 2] : null;
	const near = (a: number, b: number) => Math.abs(a - b) < 0.015;
	if (unit !== null && last !== null) {
		if (quantity !== null && near(roundMoney(quantity * unit), last)) return { quantity, unitPrice: unit, amount: last, arithmetic: 'ok' };
		if (quantity === null) {
			const pieces = Math.round(last / unit);
			if (pieces >= 1 && pieces <= 99 && near(pieces * unit, last)) return { quantity: pieces, unitPrice: unit, amount: last, arithmetic: 'ok' };
		}
		// "12x ... 1,79 91,48": quantity and unit price agree, the amount lost a digit.
		if (quantity !== null && oneDigitApart(roundMoney(quantity * unit), last)) return { quantity, unitPrice: unit, amount: roundMoney(quantity * unit), arithmetic: 'restored' };
		return { quantity: quantity ?? 1, unitPrice: unit, amount: last, arithmetic: 'failed' };
	}
	if (last !== null) {
		// "1,45 145": the amount printed without its comma confirms the unit price.
		for (const digits of bare) {
			const value = roundMoney(digits / 100);
			const pieces = quantity ?? Math.round(value / last);
			if (pieces >= 1 && pieces <= 99 && near(pieces * last, value)) return { quantity: pieces, unitPrice: last, amount: value, arithmetic: 'ok' };
		}
		// "2X ... 1,79 158": the amount lost its comma and a digit; quantity x unit price restores it.
		if (quantity !== null && quantity > 1) {
			const expected = roundMoney(quantity * last);
			const text = expected.toFixed(2).replace('.', '');
			const misread = bare.some(digits => oneDigitApart(expected, roundMoney(digits / 100)) || (String(digits).length === text.length - 1 && text.endsWith(String(digits))));
			if (misread) return { quantity, unitPrice: last, amount: expected, arithmetic: 'restored' };
		}
		const pieces = quantity ?? 1;
		// One amount: the line amount (the unit price is the one OCR loses first).
		return { quantity: pieces, unitPrice: roundMoney(last / pieces), amount: last, arithmetic: null };
	}
	return { quantity: quantity ?? 1, unitPrice: null, amount: null, arithmetic: null };
}

/**
 * Left edge of the price columns (unit price and amount) from the word boxes: the
 * words right of it on a record line are numbers and stains, never the name.
 */
function priceZoneLeft(lines: ReceiptTextLine[]): number | null {
	const words = lines.flatMap(line => line.words ?? []);
	if (!words.length) return null;
	const width = Math.max(...words.map(word => word.left + word.width));
	const lefts = words.filter(word => wordAmount(word.text.replace(':', ',')) !== null && word.left + word.width / 2 > width * 0.45).map(word => word.left).sort((a, b) => a - b);
	return lefts.length >= 3 ? lefts[Math.floor(lefts.length * 0.1)] - width * 0.01 : null;
}

/** Whether the word holding `amount` on the record stands left of the amount column. */
function unitPriceColumn(lines: ReceiptTextLine[], record: Record, amount: number, column: PriceColumn): boolean {
	for (const line of record.lines) {
		const word = lines[line].words?.find(candidate => wordAmount(candidate.text.replace(':', ',')) === amount);
		if (word) return word.left + word.width / 2 < column.left;
	}
	return false;
}

/** Name of a record: its lines without quantity, code, amounts and VAT marks. */
function recordName(lines: ReceiptTextLine[], record: Record, shape: Shape, zone: number | null = null): string {
	const parts = record.nameLines.map((line, position) => {
		const words = lines[line].words;
		let text = zone !== null && words?.length ? words.filter(word => word.left + word.width / 2 < zone).map(word => word.text).join(' ') : lines[line].text;
		if (shape === 'quantity_code' && position === 0) text = text.replace(QUANTITY_CODE, '').replace(/^\S*\d\S*\s*/u, '');
		if (shape === 'code_below' && position === 0) text = text.replace(LEADING_QUANTITY, '');
		// Amounts sit on the name line only in "4X code name 1,69 6,76"; elsewhere "1500W" or "0.38" belong to the name.
		if ((shape === 'quantity_code' && position === 0) || line === record.amountLine) text = text.replace(RECORD_AMOUNT, ' ').replace(BARE_AMOUNT, ' ');
		text = text.replace(TRAILING_QUANTITY, ' ');
		for (let round = 0; round < 3 && VAT_TOKEN.test(text); round++) text = text.replace(VAT_TOKEN, '');
		return text.replace(/[|{}\[\]<>]+/gu, ' ');
	});
	// Tokens like "7B", "760:" or ",50" are stains or misread digits; words, single letters ("P", "V"),
	// sizes ("100G", "1500W", "180X50") and numbers stay.
	const tokens = parts.join(' ').split(/\s+/u).filter(token => /\p{L}{2}/u.test(token) || /^\p{L}$/u.test(token) || /^\d{2,}(?:[.,]\d+)?\p{L}{1,3}$/u.test(token) || /^\d(?:[.,]\d+)?(?:G|KG|L|ML|CL|CM|MM|M|W|KW|V)$/iu.test(token) || /^\d+(?:[.,]\d+)?(?:[xX]\d+(?:[.,]\d+)?)?%?$/u.test(token));
	return cleanName(tokens.join(' '));
}

/**
 * Items of a receipt made of multi-line records, or null when its lines show no
 * record shape. `total` comes from the line parser.
 */
export function parseByRecords(lines: ReceiptTextLine[], startAt: number, total: number | null): ItemsParse | null {
	const region = itemRegion(lines, startAt);
	const shape = recordShape(lines, region.from, region.to);
	if (!shape) return null;
	const { records: found, discounts } = records(lines, region.from, region.to, shape, region.header);
	if (!found.length) return null;
	const items: ParsedReceiptItem[] = [];
	const zone = shape === 'quantity_code' ? priceZoneLeft(lines) : null;
	const column = shape === 'quantity_code' ? findPriceColumn(lines) : null;
	for (const record of found) {
		const amountLines = shape === 'code_below' && record.amountLine >= 0 ? [record.amountLine] : record.lines;
		const text = amountLines.map(line => lines[line].text).join(' ');
		const amounts = [...text.matchAll(RECORD_AMOUNT)].map(match => parseRecordAmount(match[0])).filter((value): value is number => value !== null && value > 0);
		const afterAmounts = text.slice(Math.max(0, text.search(RECORD_AMOUNT)));
		const bare = amounts.length ? [...afterAmounts.matchAll(BARE_AMOUNT)].map(match => Number(match[0])) : [];
		let resolved = resolveRecord(record.quantity, amounts, bare);
		// One amount on "4X ... 1,69": standing left of the amount column it is the unit price.
		if (amounts.length === 1 && record.quantity !== null && record.quantity > 1 && column && unitPriceColumn(lines, record, amounts[0], column)) {
			resolved = { quantity: record.quantity, unitPrice: amounts[0], amount: roundMoney(record.quantity * amounts[0]), arithmetic: 'restored' };
		}
		const name = recordName(lines, record, shape, zone) || record.code || '';
		if (!name) continue;
		const item = makeItem(lines, record.lines, {
			name, quantity: resolved.quantity, unit: null, unitPrice: resolved.unitPrice, grossPrice: resolved.amount ?? 0, vatCode: null
		}, resolved.arithmetic === 'failed' || resolved.arithmetic === 'restored');
		item.code = record.code;
		item.arithmetic = resolved.arithmetic;
		if (resolved.amount === null) item.priceMissing = true;
		items.push(item);
	}
	for (const line of discounts) {
		const value = [...lines[line].text.replace(/(\d)([.,]) (\d{2})/u, '$1$2$3').matchAll(RECORD_AMOUNT)].map(match => parseRecordAmount(match[0])).pop();
		const target = [...items].reverse().find(item => item.lines[0] < line && !item.priceMissing);
		if (value && target && Math.abs(value) <= target.price) applyDiscount(target, Math.abs(value), line);
	}
	const missing = items.filter(item => item.priceMissing);
	if (missing.length === 1 && total !== null) {
		const rest = roundMoney(total - items.reduce((sum, item) => sum + item.price, 0));
		if (rest > 0) Object.assign(missing[0], { grossPrice: rest, price: rest, unitPrice: roundMoney(rest / missing[0].quantity), priceMissing: false, lowConfidence: true });
	}
	return { items, total, deposit: 0, warnings: [] };
}
