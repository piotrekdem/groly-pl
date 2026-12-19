// Polish fiscal receipts ("PARAGON FISKALNY"): items "NAZWA 2 x3,49 6,98C",
// weighed items "ZIEMNIAKI 1,234 x3,49 4,31C", items whose quantity line follows
// the name, discounts "RABAT"/"OPUST" and the total "SUMA PLN".
import {
	AMOUNT_SOURCE, applyDiscount, cleanName, discountTarget, keyText, makeItem, parseAmount, parseQuantity, trailingAmount,
	type ParsedReceiptItem, type ReceiptTextLine, type ReceiptWarning
} from './common';

// Everything after these lines is the tax summary, total and payment.
const END_OF_ITEMS = /^(?:SPRZEDAZ|SUMA|PTU|RAZEM|DO ZAPLATY|GOTOWKA|KARTA|RESZTA|ROZLICZENIE|PLATNOSC|NIEFISKALNY)/;
const DISCOUNT = /^(?:RABAT|OPUST|UPUST|PROMOCJA|OBNIZKA|ZNIZKA)\b/;
const QUANTITY_TIMES_PRICE = new RegExp(String.raw`^(.*?)\s*(\d+(?:[.,]\d{1,3})?)\s*(szt\.?|kg)?\s*[x×*]\s*(${AMOUNT_SOURCE})$`, 'iu');
const TOTAL = /^(?:SUMA(?!\s*PTU)|DO ZAPLATY|RAZEM)\b/;

export type CountryParse = { items: ParsedReceiptItem[]; total: number | null; warnings: ReceiptWarning[] };

export function parsePolishItems(lines: ReceiptTextLine[]): CountryParse {
	const items: ParsedReceiptItem[] = [];
	const warnings: ReceiptWarning[] = [];
	const titleIndex = lines.findIndex(line => /PARAGON\s*FISKALNY/.test(keyText(line.text)));
	// A name printed alone on its line, waiting for its quantity line.
	let pendingName: { text: string; index: number } | null = null;
	for (let index = titleIndex + 1; index < lines.length; index++) {
		const text = lines[index].text;
		const key = keyText(text);
		if (!text) continue;
		if (END_OF_ITEMS.test(key)) break;
		const trailing = trailingAmount(text);
		if (DISCOUNT.test(key) || (trailing && trailing.amount < 0)) {
			// "Rabat MASLO -1,00A" or a bare negative amount: belongs to the previous item.
			const amount = trailing?.amount ?? parseAmount(lines[index + 1]?.text ?? '');
			if (amount === null) continue;
			const target = discountTarget(items, text, DISCOUNT);
			if (target) applyDiscount(target, amount, index);
			else warnings.push({ code: 'discount_without_item', amount: Math.abs(amount), line: index });
			pendingName = null;
			continue;
		}
		if (!trailing) {
			pendingName = { text, index };
			continue;
		}
		const quantityMatch = trailing.rest.match(QUANTITY_TIMES_PRICE);
		let name = cleanName(quantityMatch ? quantityMatch[1] : trailing.rest);
		const indexes = [index];
		if (!name && pendingName) {
			// Two-line item: "MLEKO UHT 3,2% 1L" then "2 x3,49 6,98C".
			name = cleanName(pendingName.text);
			indexes.unshift(pendingName.index);
		}
		pendingName = null;
		if (!name) continue;
		const quantity = quantityMatch ? parseQuantity(quantityMatch[2]) ?? 1 : 1;
		const unitPrice = quantityMatch ? parseAmount(quantityMatch[4]) : null;
		const weighed = !!quantityMatch && (/kg/i.test(quantityMatch[3] ?? '') || /[.,]\d{3}$/.test(quantityMatch[2]));
		items.push(makeItem(lines, indexes, {
			name, quantity, unit: weighed ? 'kg' : null,
			unitPrice: quantityMatch ? unitPrice : trailing.amount,
			grossPrice: trailing.amount, vatCode: trailing.vatCode
		}));
	}
	let total: number | null = null;
	for (const line of lines) {
		if (!TOTAL.test(keyText(line.text))) continue;
		const amount = trailingAmount(line.text)?.amount ?? null;
		if (amount !== null) { total = amount; break; }
	}
	return { items, total, warnings };
}
