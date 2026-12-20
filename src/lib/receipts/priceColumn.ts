// Price column as the anchor of a receipt photo. On a curved or creased receipt the
// amount printed at the right edge often ends up one line above or below its name,
// and the line-by-line parser then gives every item the price of its neighbour.
// Here the amounts are read from the price column (by the word boxes of the OCR),
// the item names from the text left of it, and the two sequences are aligned in
// order (dynamic programming): the order on the receipt is fixed, the distance in
// lines only costs. An amount OCR could not read still holds its place, so the
// item keeps its name and gets an empty price to fill in instead of a wrong one.
// Pure functions on OCR lines with word boxes; text without boxes is not touched.
import { AMOUNT_SOURCE, applyDiscount, cleanName, makeItem, parseAmount, parseQuantity, type ParsedReceiptItem, type ReceiptTextLine, type ReceiptWord } from './common';
import { DEPOSIT, DEPOSIT_RETURN, DISCOUNT, LOYALTY_CREDIT, NOT_AN_ITEM, SUBTOTAL, TABLE_HEADER_WORD, TAX_LINE, PAYMENT } from './keywords';
import { cutLeadingCode, keepLeadingCode, QUANTITY_LINE, amountAtEnd, hasName, isTotalLine, lineKey, weighed, weighedQuantity, type ItemsParse } from './items';
import { roundMoney } from '#lib/shoppingMoney';

/** Horizontal band of the amounts, in pixels of the image read. */
export type PriceColumn = { left: number; right: number; amounts: number };

const AMOUNT_WORD = new RegExp(String.raw`^(?:${AMOUNT_SOURCE})(?:€|EUR)?[A-G]?$`, 'iu');
const DATE_OR_TIME = /(?<!\d)(?:\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{1,2}:\d{2})(?!\d)/u;

/** Amount of one word ("9.09", "2,30€", "6,76A"), or null. */
export function wordAmount(text: string): number | null {
	if (!AMOUNT_WORD.test(text)) return null;
	return parseAmount(text.replace(/(?:€|EUR)?[A-G]?$/iu, ''));
}

/** Column titles of a table receipt ("QTE DESCRIPTION PRIX MONTANT T"): two or more titles. */
export function isTableHeader(key: string): boolean {
	return (key.match(new RegExp(TABLE_HEADER_WORD.source, 'gu')) ?? []).length >= 2;
}

const rightOf = (word: ReceiptWord) => word.left + word.width;
const centreOf = (word: ReceiptWord) => word.left + word.width / 2;

/**
 * The rightmost column of amounts: amount words in the right half of the receipt,
 * grouped by their right edges (a gap of 5 % of the width starts a new group). A
 * group needs three amounts; null when the lines carry no word boxes.
 */
export function findPriceColumn(lines: ReceiptTextLine[]): PriceColumn | null {
	const words = lines.flatMap(line => line.words ?? []);
	if (!words.length) return null;
	const width = Math.max(...words.map(rightOf));
	const amounts = words.filter(word => wordAmount(word.text) !== null && centreOf(word) > width * 0.5).sort((a, b) => rightOf(a) - rightOf(b));
	if (amounts.length < 3) return null;
	const groups: ReceiptWord[][] = [];
	for (const word of amounts) {
		const last = groups[groups.length - 1];
		if (last && rightOf(word) - rightOf(last[last.length - 1]) <= width * 0.05) last.push(word);
		else groups.push([word]);
	}
	const column = [...groups].reverse().find(group => group.length >= 3);
	if (!column) return null;
	const margin = width * 0.02;
	return { left: Math.min(...column.map(word => word.left)) - margin, right: Math.max(...column.map(rightOf)) + margin, amounts: column.length };
}

/** What a line holds in the price column: an amount, an unreadable mark, or nothing. */
type Slot = { line: number; amount: number | null };
/**
 * A name and its quantity line: `expected` is N x price when both were read; with
 * only the unit price read ("‘ah fh 1,00€" for "2 X 1.00€") `perPiece` is set and
 * the amount must be a whole number of pieces.
 */
type NameRow = { first: number; last: number; text: string; quantity: number; unit: 'kg' | null; unitPrice: number | null; expected: number | null; perPiece: number | null };
type Row =
	| { kind: 'name'; line: number; text: string }
	| { kind: 'quantity'; line: number; text: string }
	| { kind: 'discount'; line: number; text: string; amount: number | null }
	| { kind: 'deposit'; line: number; text: string; amount: number | null }
	| { kind: 'other'; line: number };

/** Splits one line into the text left of the column and what stands in the column. */
function splitLine(line: ReceiptTextLine, column: PriceColumn): { name: string; slot: Slot['amount'] | 'unread' | null } {
	const words = line.words ?? [];
	const inColumn = words.filter(word => centreOf(word) >= column.left && centreOf(word) <= column.right);
	const left = words.filter(word => centreOf(word) < column.left);
	const name = left.map(word => word.text).join(' ').trim();
	if (!inColumn.length) return { name, slot: null };
	const text = inColumn.map(word => word.text).join(' ');
	const amount = amountAtEnd(text)?.amount ?? wordAmount(inColumn[inColumn.length - 1].text);
	if (amount !== null && amount !== undefined) return { name, slot: amount };
	// Two or three letters, digits or signs where an amount stands: a misread amount.
	return { name, slot: text.replace(/\s/gu, '').length <= 8 && !/\p{L}{4}/u.test(text) ? 'unread' : null };
}

/** Pieces when `amount` is 2 to 99 times `unitPrice`, otherwise null. */
function piecesFor(amount: number, unitPrice: number): number | null {
	if (unitPrice <= 0) return null;
	const pieces = Math.round(amount / unitPrice);
	return pieces >= 2 && pieces <= 99 && Math.abs(pieces * unitPrice - amount) < 0.005 ? pieces : null;
}

/** A quantity line OCR garbled but whose unit price survived: few letters and an amount at the end. */
function looksLikeQuantityLine(text: string): number | null {
	const found = amountAtEnd(text);
	if (!found || found.amount <= 0) return null;
	const letters = found.rest.match(/\p{L}/gu)?.length ?? 0;
	return letters <= 4 && !/\p{L}{3}/u.test(found.rest) ? found.amount : null;
}

const SKIP_NAME = 1.5;
// A name with "N x price" under it can stand without a slot: its amount is known.
const SELF_PRICED = 0.3;
const SKIP_SLOT = 2;
const SKIP_UNREAD = 0.6;
const MAX_DISTANCE = 2;

/** Cost of giving a slot to a name: lines between them, cheaper when the amount fits "N x price". */
function pairCost(name: NameRow, slot: Slot): number {
	const distance = slot.line < name.first ? name.first - slot.line : slot.line > name.last ? slot.line - name.last : 0;
	if (distance > MAX_DISTANCE) return Infinity;
	let cost = distance + (slot.line < name.first ? 0.2 : 0);
	if (slot.amount === null) cost += 0.5;
	else if (name.expected !== null) cost += Math.abs(name.expected - slot.amount) < 0.015 ? -1 : 1.5;
	else if (name.perPiece !== null) cost += piecesFor(slot.amount, name.perPiece) !== null ? -1 : 1.5;
	return cost;
}

/**
 * Order-keeping alignment of names and slots with the lowest total cost. A pair
 * [name, -1] is a name priced by its own "N x price" line. (parseByPriceColumn adds
 * [name, -2] for a name left between priced names: an item whose amount was lost.)
 */
export function alignNamesToSlots(names: NameRow[], slots: Slot[]): Array<[number, number]> {
	const n = names.length, m = slots.length;
	const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(Infinity));
	const move: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
	cost[0][0] = 0;
	const skipSlot = (j: number) => (slots[j].amount === null ? SKIP_UNREAD : SKIP_SLOT);
	for (let i = 0; i <= n; i++) {
		for (let j = 0; j <= m; j++) {
			if (i === 0 && j === 0) continue;
			let best = Infinity, from = 0;
			if (i > 0 && cost[i - 1][j] + SKIP_NAME < best) { best = cost[i - 1][j] + SKIP_NAME; from = 1; }
			if (i > 0 && names[i - 1].expected !== null && cost[i - 1][j] + SELF_PRICED < best) { best = cost[i - 1][j] + SELF_PRICED; from = 4; }
			if (j > 0 && cost[i][j - 1] + skipSlot(j - 1) < best) { best = cost[i][j - 1] + skipSlot(j - 1); from = 2; }
			if (i > 0 && j > 0) {
				const pair = cost[i - 1][j - 1] + pairCost(names[i - 1], slots[j - 1]);
				if (pair < best) { best = pair; from = 3; }
			}
			cost[i][j] = best;
			move[i][j] = from;
		}
	}
	const pairs: Array<[number, number]> = [];
	for (let i = n, j = m; i > 0 || j > 0;) {
		const from = move[i][j];
		if (from === 3) { pairs.unshift([i - 1, j - 1]); i--; j--; }
		else if (from === 4) { pairs.unshift([i - 1, -1]); i--; }
		else if (from === 1) i--;
		else j--;
	}
	return pairs;
}

/**
 * Items of a receipt photo read through its price column. `total` and `deposit`
 * come from the line parser (the total line is found the same way). Returns null
 * when the lines have no word boxes or no price column.
 */
export function parseByPriceColumn(lines: ReceiptTextLine[], startAt: number, total: number | null, column: PriceColumn | null = findPriceColumn(lines)): ItemsParse | null {
	if (!column) return null;
	const rows: Row[] = [];
	const slots: Slot[] = [];
	let deposit = 0;
	for (let index = startAt; index < lines.length; index++) {
		const line = lines[index];
		if (!line.words?.length) continue;
		const key = lineKey(line.text);
		if (isTotalLine(key) || PAYMENT.test(key)) break;
		const { name, slot } = splitLine(line, column);
		const nameKey = lineKey(name);
		const amount = typeof slot === 'number' ? slot : null;
		if (SUBTOTAL.test(nameKey) || TAX_LINE.test(nameKey) || LOYALTY_CREDIT.test(nameKey) || isTableHeader(key)) { rows.push({ kind: 'other', line: index }); continue; }
		if (DEPOSIT.test(nameKey)) {
			if (amount !== null) deposit = roundMoney(deposit + (amount < 0 || DEPOSIT_RETURN.test(nameKey) ? -Math.abs(amount) : Math.abs(amount)));
			continue;
		}
		if (DISCOUNT.test(nameKey) || (amount !== null && amount < 0)) {
			rows.push({ kind: 'discount', line: index, text: name, amount });
			continue;
		}
		if (slot !== null) slots.push({ line: index, amount });
		if (QUANTITY_LINE.test(name) || looksLikeQuantityLine(name) !== null) rows.push({ kind: 'quantity', line: index, text: name });
		else if (hasName(name) && !NOT_AN_ITEM.some(pattern => pattern.test(nameKey)) && !DATE_OR_TIME.test(name)) rows.push({ kind: 'name', line: index, text: name });
		else rows.push({ kind: 'other', line: index });
	}
	// Marks in the column well above the first amount read are header noise, not lost amounts.
	const firstRead = slots.find(slot => slot.amount !== null)?.line;
	if (firstRead !== undefined) while (slots.length && slots[0].amount === null && slots[0].line < firstRead - MAX_DISTANCE - 1) slots.shift();
	if (!slots.length) return null;

	// Names with the quantity line printed under them ("BURGER" / "2 X 1.00€").
	const firstSlot = slots[0].line;
	const names: NameRow[] = [];
	for (const [position, row] of rows.entries()) {
		if (row.kind !== 'name' || row.line < firstSlot - MAX_DISTANCE) continue;
		const entry: NameRow = { first: row.line, last: row.line, text: row.text, quantity: 1, unit: null, unitPrice: null, expected: null, perPiece: null };
		const next = rows[position + 1];
		const below = next?.kind === 'quantity' && next.line === row.line + 1 ? next : null;
		const quantity = below ? below.text.match(QUANTITY_LINE) : null;
		if (below && !quantity) {
			entry.perPiece = looksLikeQuantityLine(below.text);
			entry.unitPrice = entry.perPiece;
			entry.last = below.line;
		}
		if (quantity && next) {
			const raw = parseQuantity(quantity[1]) ?? 1;
			entry.quantity = weighedQuantity(raw, quantity[2]);
			entry.unit = weighed(quantity[2], quantity[1]);
			entry.unitPrice = parseAmount(quantity[3]);
			entry.expected = entry.unitPrice !== null ? roundMoney(entry.quantity * entry.unitPrice) : null;
			entry.last = next.line;
		}
		names.push(entry);
	}
	if (!names.length) return null;

	const items: ParsedReceiptItem[] = [];
	const aligned = alignNamesToSlots(names, slots);
	// A name left without an amount between priced names is an item whose amount OCR lost.
	const first = aligned.length ? aligned[0][0] : 0;
	const last = aligned.length ? aligned[aligned.length - 1][0] : -1;
	const placed = new Set(aligned.map(([nameIndex]) => nameIndex));
	for (let nameIndex = first + 1; nameIndex < last; nameIndex++) if (!placed.has(nameIndex)) aligned.push([nameIndex, -2]);
	aligned.sort((a, b) => a[0] - b[0]);
	for (const [nameIndex, slotIndex] of aligned) {
		const name = names[nameIndex];
		const slot: Slot = slotIndex >= 0 ? slots[slotIndex] : { line: name.last, amount: slotIndex === -1 ? name.expected : null };
		const amount = slot.amount ?? name.expected;
		const pieces = name.perPiece !== null && slot.amount !== null ? piecesFor(slot.amount, name.perPiece) : null;
		if (pieces !== null) name.quantity = pieces;
		const indexes = [...new Set([name.first, name.last, slot.line])].sort((a, b) => a - b);
		const cut = cutLeadingCode(name.text);
		const item = makeItem(lines, indexes, {
			name: cleanName(cut.name),
			quantity: name.quantity, unit: name.unit,
			unitPrice: name.unitPrice ?? (amount !== null ? roundMoney(amount / name.quantity) : null),
			grossPrice: amount ?? 0, vatCode: null
		}, slot.amount === null);
		keepLeadingCode(item, cut.code);
		if (amount === null) item.priceMissing = true;
		items.push(item);
	}
	for (const row of rows) {
		if (row.kind !== 'discount' || row.amount === null) continue;
		const target = [...items].reverse().find(item => item.lines[0] < row.line && !item.priceMissing && item.price >= Math.abs(row.amount!));
		if (target) applyDiscount(target, Math.abs(row.amount), row.line);
	}
	// One amount unread and the total printed: the amount is what the total leaves.
	const missing = items.filter(item => item.priceMissing);
	if (missing.length === 1 && total !== null) {
		const rest = roundMoney(total - deposit - items.reduce((sum, item) => sum + item.price, 0));
		if (rest > 0) {
			Object.assign(missing[0], { grossPrice: rest, price: rest, unitPrice: roundMoney(rest / missing[0].quantity), priceMissing: false, lowConfidence: true });
		}
	}
	return { items, total, deposit, warnings: [] };
}

/** Whether the parse closes on the printed total, and how far it is from it. */
export function closesOn(parse: ItemsParse): { closes: boolean; distance: number } {
	if (parse.total === null) return { closes: false, distance: Infinity };
	const sum = roundMoney(parse.items.reduce((total, item) => total + item.price, 0) + parse.deposit);
	const distance = Math.abs(parse.total - sum);
	return { closes: distance < 0.01, distance };
}

