// Item list of any receipt, read by the shape of its lines (no product names are
// hard-coded). Handles:
// - one-line items "NAME [vat] [qty x price] AMOUNT [vat]", with an optional article
//   number or tax code before the name ("2538438 axe deospray 5.38", "6 NUTELLA 4,79");
// - a quantity line under the item ("= 2 x 1.79", "2 x 1,25 € 2,50") or under a name
//   printed alone ("POMMES" / "0,532 kg x 2,99 €/kg 1,59"), and continuation lines;
// - weighed items in kg, g or l with a unit price;
// - discounts under an item or named in the discount line, and a discount section
//   after the total that is matched to earlier items;
// - e-receipt columns "NAME QTY UNIT-PRICE AMOUNT VAT" (E.Leclerc, Intermarché PDFs);
// - deposits (kaucja, Pfand, consigne) and their returns, kept apart from prices;
// - loyalty credits put on the card ("Ticket E.Leclerc"), which change no price;
// - department subtotals, tax summaries, loyalty, adverts and payment terminal lines.
import {
	AMOUNT_SOURCE, CURRENCY_MARK, applyDiscount, cleanName, discountTarget, keyText, makeItem, parseAmount, parseQuantity, trailingAmount,
	type ParsedReceiptItem, type ReceiptTextLine, type ReceiptWarning
} from './common';
import { DEPOSIT, DEPOSIT_RETURN, DISCOUNT, DISCOUNT_SECTION, LOYALTY_CREDIT, NOT_AN_ITEM, PAYMENT, STRONG_TOTAL, SUBTOTAL, TAX_LINE, TOTAL } from './keywords';
import { roundMoney } from '#lib/shoppingMoney';
import { looksAlike } from './fuzzy';
import { isStoreItemCode } from './storeItemCode';

/** `deposit`: deposits charged minus deposits returned (negative when more came back). */
export type ItemsParse = { items: ParsedReceiptItem[]; total: number | null; deposit: number; warnings: ReceiptWarning[] };

const QTY = String.raw`(\d+(?:[.,]\d{1,3})?)`;
const UNIT = String.raw`(kg|g|l|ml|szt\.?|st\.?|stk\.?|pcs?\.?|pc|x)`;
const TIMES = String.raw`[x×*@]`;
// "2 x 3,49", "1,234 kg x 3,49 €/kg", "0.482 kg @ £1.99/kg"
const QTY_TIMES_PRICE = String.raw`${QTY}\s*${UNIT}?\s*${TIMES}\s*(?:[€£$]\s?)?(${AMOUNT_SOURCE})\s*${CURRENCY_MARK}?\s*(?:\/\s*(?:kg|l|g))?`;
// "2,99 x 1" (unit price first, Lidl FR)
const PRICE_TIMES_QTY = String.raw`(${AMOUNT_SOURCE})\s*${CURRENCY_MARK}?\s*${TIMES}\s*(\d{1,3})`;

/** A line holding only a quantity, with an optional line total: "= 2 x 1.79", "2 X 1,25 2,50 €". */
export const QUANTITY_LINE = new RegExp(String.raw`^=?\s*${QTY_TIMES_PRICE}(?:\s+(?:[€£$]\s?)?(${AMOUNT_SOURCE})\s*${CURRENCY_MARK}?\s*[A-G0-9]?)?$`, 'iu');
const NAME_WITH_QTY = new RegExp(String.raw`^(.*?)\s*=?\s*${QTY_TIMES_PRICE}$`, 'iu');
const NAME_WITH_PRICE_QTY = new RegExp(String.raw`^(.*?)\s*${PRICE_TIMES_QTY}$`, 'iu');
// E-receipt columns after the line total came off the end: "JUS D'ORANGE 1L 2 1,89",
// "TOMATES GRAPPE 0,846 kg 3,49 €/kg". Taken only when quantity × price gives the amount.
const NAME_QTY_UNIT_PRICE = new RegExp(String.raw`^(.*\p{L}.*?)\s+${QTY}\s*(kg|g|l|ml)?\s+(?:[€£$]\s?)?(${AMOUNT_SOURCE})\s*${CURRENCY_MARK}?\s*(?:\/\s*(?:kg|l|g))?$`, 'iu');

const DATE_OR_TIME = /(?<!\d)(?:\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|20\d{2}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}:\d{2}(?::\d{2})?)(?!\d)/u;
export const LEADING_CODE = /^(?:[0-9A-F]\s+(?![Xx×]\s)(?=.*\p{L}))?(?:(\d{5,8})\s+(?=.*\p{L}))?/u;

/**
 * A name without the VAT letter and the shop's own article code printed before it
 * ("0134929 PÂTÉ DE LLE POLONAIS"), with that code kept: 5–8 digits followed by a
 * word, so a count ("2 X ...") or a weight ("500 G") is never one.
 */
export function cutLeadingCode(text: string): { name: string; code: string | null } {
	const match = text.match(LEADING_CODE);
	return { name: text.slice(match?.[0].length ?? 0), code: match?.[1] ?? null };
}

/** Keeps a code cut from the name: a shop article code, or an 8-digit EAN for the barcode step. */
export function keepLeadingCode(item: ParsedReceiptItem, code: string | null): void {
	if (!code) return;
	if (isStoreItemCode(code)) item.storeItemCode ??= code;
	else item.code ??= code;
}
const TRAILING_VAT = /\s+[A-G]$/u;
const CURRENCY_WORDS = /\b(?:EUR|PLN|ZL|GBP|USD|CHF)\b|[€£$]/giu;

/** Two or more letters in a row, after removing currency words: an item needs a name. */
export const hasName = (value: string) => /\p{L}{2,}/u.test(value.replace(CURRENCY_WORDS, ' '));

/** Key text without a leading currency word ("EUR Especes" -> "ESPECES"). */
export const lineKey = (text: string) => keyText(text).replace(/^(?:EUR|PLN|GBP|USD|CHF|[€£$])\*?\s+/u, '');

export const isTotalLine = (key: string) => STRONG_TOTAL.test(key) || (TOTAL.test(key) && !SUBTOTAL.test(key) && !TAX_LINE.test(key.replace(TOTAL, '').trim())) || misreadStrongTotal(key);

// "NEX-+ SAYER EN EURO : 121,92" for "NET A PAYER EN EURO": a word of the amount-to-pay
// phrase within one edit, on a line that ends with an amount.
const TO_PAY_WORDS = ['PAYER', 'ZAPLATY', 'ZAHLEN'];
function misreadStrongTotal(key: string): boolean {
	if (!/\d[.,]\d{2}\D{0,3}$/u.test(key)) return false;
	const words = key.match(/\p{L}{5,}/gu) ?? [];
	return words.some(word => TO_PAY_WORDS.some(target => looksAlike(word, target)));
}

/**
 * A trailing amount, tolerating up to two short noise tokens after it ("3.16 ES",
 * "5.38 ; we"): OCR reads stains and the paper edge as characters.
 */
export function amountAtEnd(text: string): { rest: string; amount: number; vatCode: string | null; noisy: boolean; clean: string } | null {
	const strict = trailingAmount(text);
	if (strict) return { ...strict, noisy: false, clean: text };
	// "-239, 95": a space read inside the amount.
	const joined = text.replace(/(\d)([.,]) (\d{2})(?!\d)(?=\D{0,4}$)/u, '$1$2$3');
	if (joined !== text) {
		const found = trailingAmount(joined);
		if (found) return { ...found, noisy: true, clean: joined };
	}
	const tokens = text.split(' ');
	for (let drop = 1; drop <= 2 && tokens.length - drop >= 1; drop++) {
		const noise = tokens.slice(-drop);
		if (noise.some(token => /\d/u.test(token) || token.length > 5)) return null;
		const clean = tokens.slice(0, -drop).join(' ');
		const found = trailingAmount(clean);
		if (found) return { ...found, noisy: true, clean };
	}
	return null;
}

/** Amount of a total line; "TOTAL TTC:1 16,32€" (a space read after the first digit) is 116,32. */
function totalAmount(text: string): number | null {
	return amountAtEnd(text.replace(/:\s?(\d) (\d{1,2}[.,]\d{2})(?!\d)/u, ':$1$2'))?.amount ?? null;
}

const near = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;

export function weighed(unit: string | undefined, quantity: string): 'kg' | null {
	return /^(?:kg|g|l|ml)$/iu.test(unit ?? '') || /[.,]\d{3}$/u.test(quantity) ? 'kg' : null;
}

/** Quantity in kg (or l) for weighed items printed in grams / millilitres. */
export function weighedQuantity(value: number, unit: string | undefined): number {
	return /^(?:g|ml)$/iu.test(unit ?? '') ? roundMoney(value / 1000) : value;
}

export function parseItems(lines: ReceiptTextLine[], startAt = 0): ItemsParse {
	const items: ParsedReceiptItem[] = [];
	const warnings: ReceiptWarning[] = [];
	let pending: { text: string; index: number } | null = null;
	let previous: ParsedReceiptItem | null = null;
	// A multiplier printed above its item ("3 X 1,10   3,30" / "EAU MINERALE 1,5L 3,30"),
	// or one whose item lost its place on a creased photo: used by the next line only.
	let orphan: { index: number; quantity: number; unit: 'kg' | null; unitPrice: number | null; total: number | null } | null = null;
	let end = lines.length;
	// Discounts printed after a final SUBTOTAL repeat or complete those under the items.
	let afterSubtotal = false;
	const lateDiscounts: Array<{ text: string; amount: number; index: number }> = [];
	let deposit = 0;
	const addDeposit = (text: string, amount: number) => {
		const returned = amount < 0 || DEPOSIT_RETURN.test(keyText(text));
		deposit = roundMoney(deposit + (returned ? -Math.abs(amount) : Math.abs(amount)));
	};
	const discountWithoutItem = (amount: number, index: number) => warnings.push({ code: 'discount_without_item', amount: Math.abs(amount), line: index });

	for (let index = startAt; index < lines.length; index++) {
		const text = lines[index].text;
		if (!text) continue;
		const key = lineKey(text);
		if (isTotalLine(key) || PAYMENT.test(key)) { end = index; break; }
		if (SUBTOTAL.test(key) || TAX_LINE.test(key) || NOT_AN_ITEM[0].test(key)) {
			if (SUBTOTAL.test(key)) afterSubtotal = true;
			pending = null;
			continue;
		}
		const found = amountAtEnd(text);
		// Deposits and loyalty credits before discounts: "ZWROT KAUCJI -1,50" and
		// "Ticket E.Leclerc 0,40" change no product price.
		if (found && DEPOSIT.test(key)) {
			addDeposit(text, found.amount);
			pending = null;
			continue;
		}
		if (LOYALTY_CREDIT.test(key)) {
			pending = null;
			continue;
		}
		// Discounts first: "CLUBCARD SAVING -0.50" is a discount, not a loyalty banner.
		if (found && (found.amount < 0 || DISCOUNT.test(key)) && afterSubtotal) {
			lateDiscounts.push({ text, amount: Math.abs(found.amount), index });
			pending = null;
			continue;
		}
		if (found && (found.amount < 0 || DISCOUNT.test(key))) {
			const target = discountTarget(items, text, DISCOUNT);
			if (target) applyDiscount(target, found.amount, index);
			else discountWithoutItem(found.amount, index);
			pending = null;
			previous = null;
			continue;
		}
		if (NOT_AN_ITEM.some(pattern => pattern.test(key)) || DATE_OR_TIME.test(text)) {
			pending = null;
			continue;
		}
		const quantityLine = text.match(QUANTITY_LINE) ?? (found?.noisy ? found.clean.match(QUANTITY_LINE) : null);
		if (quantityLine) {
			const quantity = parseQuantity(quantityLine[1]) ?? 1;
			const unitPrice = parseAmount(quantityLine[3]);
			const lineTotal = quantityLine[4] ? parseAmount(quantityLine[4]) : null;
			const unit = weighed(quantityLine[2], quantityLine[1]);
			const amount = weighedQuantity(quantity, quantityLine[2]);
			const computed = unitPrice !== null ? roundMoney(amount * unitPrice) : null;
			// The quantity of the item above, or of a name printed alone just before it?
			let fitsPrevious = false;
			if (previous && previous.quantity === 1 && previous.discount === 0) {
				fitsPrevious = lineTotal !== null
					? near(lineTotal, previous.grossPrice, 0.005) || (!pending && computed !== null && near(computed, previous.grossPrice, 0.015))
					: computed === null ? !pending : near(computed, previous.grossPrice, Math.max(0.02, previous.grossPrice * 0.05));
			}
			if (previous && fitsPrevious) {
				// "acidas douchegel 3.58" / "250ml dynamic" / "= 2 x 1.79"
				if (pending && pending.index > previous.lines[previous.lines.length - 1]) {
					previous.name = cleanName(`${previous.name} ${pending.text}`);
					previous.lines.push(pending.index);
				}
				previous.quantity = amount;
				previous.unit = unit;
				previous.unitPrice = unitPrice;
				if (lineTotal !== null && lineTotal !== previous.grossPrice) {
					previous.grossPrice = lineTotal;
					previous.price = roundMoney(lineTotal - previous.discount);
				}
				previous.lines.push(index);
			} else if (pending && hasName(pending.text)) {
				// "POMMES GOLDEN" / "0,532 kg x 2,99 €/kg 1,59 €"
				const grossPrice = lineTotal ?? computed;
				if (grossPrice !== null) {
					items.push(makeItem(lines, [pending.index, index], { name: cleanName(pending.text), quantity: amount, unit, unitPrice, grossPrice, vatCode: lineTotal !== null ? found?.vatCode ?? null : null }, !!found?.noisy));
				}
			} else {
				orphan = { index, quantity: amount, unit, unitPrice, total: lineTotal ?? computed };
			}
			pending = null;
			previous = null;
			continue;
		}
		if (!found) {
			if (DISCOUNT.test(key)) {
				// "Rabat" with the amount on the next line.
				const amount = parseAmount(lines[index + 1]?.text ?? '');
				if (amount !== null) {
					const target = discountTarget(items, text, DISCOUNT);
					if (target) applyDiscount(target, amount, index + 1);
					else discountWithoutItem(amount, index);
					index++;
				}
				continue;
			}
			// A name alone on its line, a continuation of the previous name or header noise.
			pending = { text, index };
			continue;
		}
		let rest = found.rest;
		let quantity = 1, unitPrice: number | null = found.amount, unit: 'kg' | null = null;
		const withQty = rest.match(NAME_WITH_QTY);
		const withPriceQty = withQty ? null : rest.match(NAME_WITH_PRICE_QTY);
		const columns = withQty || withPriceQty ? null : rest.match(NAME_QTY_UNIT_PRICE);
		const columnQuantity = columns ? parseQuantity(columns[2]) : null;
		const columnPrice = columns ? parseAmount(columns[4]) : null;
		const columnAmount = columnQuantity !== null ? weighedQuantity(columnQuantity, columns![3]) : null;
		const columnsFit = columnAmount !== null && columnPrice !== null && near(roundMoney(columnAmount * columnPrice), found.amount, 0.011);
		if (withQty) {
			rest = withQty[1];
			const raw = parseQuantity(withQty[2]) ?? 1;
			quantity = weighedQuantity(raw, withQty[3]);
			unit = weighed(withQty[3], withQty[2]);
			unitPrice = parseAmount(withQty[4]);
			rest = rest.replace(TRAILING_VAT, '');
		} else if (withPriceQty) {
			rest = withPriceQty[1];
			unitPrice = parseAmount(withPriceQty[2]);
			quantity = Number(withPriceQty[3]) || 1;
		} else if (columns && columnsFit) {
			rest = columns[1];
			quantity = columnAmount!;
			unit = weighed(columns[3], columns[2]);
			unitPrice = columnPrice;
		}
		const cut = cutLeadingCode(rest);
		let name = cleanName(cut.name);
		const indexes = [index];
		if (!hasName(name) && pending && hasName(pending.text)) {
			// "MLEKO UHT 3,2% 1L" / "2 x3,49 6,98C"
			name = cleanName(pending.text);
			indexes.unshift(pending.index);
		}
		pending = null;
		if (!hasName(name)) { previous = null; continue; }
		if (orphan && orphan.index === indexes[0] - 1 && quantity === 1 && orphan.total !== null && near(orphan.total, found.amount, 0.011)) {
			quantity = orphan.quantity;
			unit = orphan.unit;
			unitPrice = orphan.unitPrice;
			indexes.unshift(orphan.index);
		}
		orphan = null;
		const item = makeItem(lines, indexes, { name, quantity, unit, unitPrice, grossPrice: found.amount, vatCode: found.vatCode }, found.noisy);
		keepLeadingCode(item, cut.code);
		items.push(item);
		afterSubtotal = false;
		previous = item;
	}

	let total: number | null = null;
	for (let index = end; index < lines.length && total === null; index++) {
		const key = lineKey(lines[index].text);
		if (isTotalLine(key)) total = totalAmount(lines[index].text);
	}
	// A total printed with a stronger label later on ("SUMME" then "ZU ZAHLEN") wins.
	for (let index = end; index < lines.length; index++) {
		if (!STRONG_TOTAL.test(lineKey(lines[index].text))) continue;
		const amount = totalAmount(lines[index].text) ?? undefined;
		if (amount !== undefined) { total = amount; break; }
	}
	// Polish receipts print deposits after the fiscal "SUMA", before "DO ZAPLATY".
	for (let index = end + 1; index < lines.length; index++) {
		const key = lineKey(lines[index].text);
		if (STRONG_TOTAL.test(key) || PAYMENT.test(key)) break;
		const found = DEPOSIT.test(key) ? amountAtEnd(lines[index].text) : null;
		if (found) addDeposit(lines[index].text, found.amount);
	}
	applyDiscountSection(lines, end, items, total, lateDiscounts);
	return { items, total: total === null ? null : Math.abs(total), deposit, warnings };
}

/**
 * Discounts listed after the total ("BONS DE REDUCTION" ... "Total Bon immediat -1,80").
 * Only the part not already subtracted under the items is applied, to the item the
 * line names, otherwise to the item that already had a discount, otherwise the last one.
 */
function applyDiscountSection(lines: ReceiptTextLine[], from: number, items: ParsedReceiptItem[], total: number | null, late: Array<{ text: string; amount: number; index: number }> = []) {
	let inSection = false;
	let sectionTotal: number | null = null;
	const entries: Array<{ text: string; amount: number; index: number }> = [...late];
	for (let index = from; index < lines.length; index++) {
		const key = lineKey(lines[index].text);
		const found = amountAtEnd(lines[index].text);
		if (DISCOUNT_SECTION.test(key)) {
			inSection = true;
			if (found && found.amount !== 0) entries.push({ text: lines[index].text, amount: Math.abs(found.amount), index });
			continue;
		}
		if (!inSection) continue;
		if (!found) continue;
		if (/^(?:TOTAL|SUMME|SUMA|RAZEM|GESAMT)\b/u.test(key)) { sectionTotal = Math.abs(found.amount); inSection = false; continue; }
		if (found.amount < 0 || DISCOUNT.test(key)) entries.push({ text: lines[index].text, amount: Math.abs(found.amount), index });
		else inSection = false;
	}
	if (!entries.length && sectionTotal === null) return;
	const listed = sectionTotal ?? roundMoney(entries.reduce((sum, entry) => sum + entry.amount, 0));
	const applied = roundMoney(items.reduce((sum, item) => sum + item.discount, 0));
	let remaining = roundMoney(listed - applied);
	if (remaining < 0.01 || !items.length) return;
	const itemsTotal = roundMoney(items.reduce((sum, item) => sum + item.price, 0));
	// Only when it brings the items closer to the printed total (or no total was read).
	if (total !== null && Math.abs(itemsTotal - remaining - total) >= Math.abs(itemsTotal - total)) return;
	for (const entry of entries) {
		if (remaining < 0.01) break;
		const named = discountTarget(items.filter(item => item.discount === 0), entry.text, DISCOUNT_SECTION);
		const words = keyText(entry.text).replace(DISCOUNT_SECTION, ' ').replace(DISCOUNT, ' ').match(/\p{L}{3,}/gu) ?? [];
		if (!named || !words.some(word => keyText(named.name).includes(word))) continue;
		const amount = Math.min(entry.amount, remaining, named.price);
		applyDiscount(named, amount, entry.index);
		remaining = roundMoney(remaining - amount);
	}
	if (remaining >= 0.01) {
		const target = [...items].reverse().find(item => item.discount > 0 && item.price >= remaining) ?? [...items].reverse().find(item => item.price >= remaining);
		const line = entries[entries.length - 1]?.index ?? from;
		if (target) applyDiscount(target, remaining, line);
	}
}
