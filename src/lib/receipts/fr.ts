// French receipts ("ticket de caisse"): items "LAIT DEMI ECREME 1,15 €", a
// quantity line "2 x 1,25 €" or "0,532 kg x 2,99 €/kg" under the name, discounts
// "REMISE"/"RÉDUCTION" and the total "TOTAL A PAYER".
import {
	AMOUNT_SOURCE, applyDiscount, cleanName, discountTarget, keyText, makeItem, parseAmount, parseQuantity, trailingAmount,
	type ParsedReceiptItem, type ReceiptTextLine, type ReceiptWarning
} from './common';
import type { CountryParse } from './pl';
import { roundMoney } from '#lib/shoppingMoney';

const END_OF_ITEMS = /^(?:SOUS\s*-?\s*TOTAL|TOTAL|MONTANT|NET A PAYER|A PAYER|CB\b|CARTE|ESPECES|RENDU|TVA\b|TAUX|PAIEMENT|REGLEMENT)/;
const DISCOUNT = /^(?:REMISE|REDUCTION|RABAIS|BON DE REDUCTION|BON REDUCTION|COUPON|PROMO|AVANTAGE|ECONOMIE)\b/;
// "2 x 1,25 €", "2 X 1,25 2,50", "0,532 kg x 2,99 €/kg 1,59"
const QUANTITY_LINE = new RegExp(String.raw`^(\d+(?:[.,]\d{1,3})?)\s*(kg)?\s*[x×*]\s*(${AMOUNT_SOURCE})\s*(?:€|EUR)?\s*(?:\/\s*kg)?(?:\s+(${AMOUNT_SOURCE})\s*(?:€|EUR)?\s*[A-Z0-9]?)?$`, 'iu');
const TOTALS: RegExp[] = [/^(?:TOTAL A PAYER|NET A PAYER|MONTANT A PAYER|MONTANT DU)\b/, /^TOTAL TTC\b/, /^TOTAL\b(?!\s*(?:TVA|HT|REMISE|ECONOMIE|DES REMISES))/];

export function parseFrenchItems(lines: ReceiptTextLine[]): CountryParse {
	const items: ParsedReceiptItem[] = [];
	const warnings: ReceiptWarning[] = [];
	let pendingName: { text: string; index: number } | null = null;
	// The item printed on the previous line, which a quantity line may complete.
	let previous: ParsedReceiptItem | null = null;
	for (let index = 0; index < lines.length; index++) {
		const text = lines[index].text;
		const key = keyText(text);
		if (!text) continue;
		if (END_OF_ITEMS.test(key)) break;
		const quantityLine = text.match(QUANTITY_LINE);
		if (quantityLine) {
			const quantity = parseQuantity(quantityLine[1]) ?? 1;
			const unitPrice = parseAmount(quantityLine[3]);
			const lineTotal = quantityLine[4] ? parseAmount(quantityLine[4]) : null;
			const weighed = !!quantityLine[2] || /[.,]\d{3}$/.test(quantityLine[1]);
			const computed = unitPrice !== null ? roundMoney(quantity * unitPrice) : null;
			if (pendingName) {
				// Name alone on its line, quantity and amount on the next one.
				const grossPrice = lineTotal ?? computed;
				if (grossPrice !== null) items.push(makeItem(lines, [pendingName.index, index], {
					name: cleanName(pendingName.text), quantity, unit: weighed ? 'kg' : null, unitPrice, grossPrice, vatCode: null
				}));
				pendingName = null;
			} else if (previous && previous.quantity === 1 && previous.unitPrice === previous.grossPrice) {
				previous.quantity = quantity;
				previous.unit = weighed ? 'kg' : null;
				previous.unitPrice = unitPrice;
				if (lineTotal !== null && lineTotal !== previous.grossPrice) {
					previous.grossPrice = lineTotal;
					previous.price = roundMoney(lineTotal - previous.discount);
				}
				previous.lines.push(index);
			}
			previous = null;
			continue;
		}
		const trailing = trailingAmount(text);
		if (DISCOUNT.test(key) || (trailing && trailing.amount < 0)) {
			const amount = trailing?.amount ?? parseAmount(lines[index + 1]?.text ?? '');
			if (amount === null) continue;
			const target = discountTarget(items, text, DISCOUNT);
			if (target) applyDiscount(target, amount, index);
			else warnings.push({ code: 'discount_without_item', amount: Math.abs(amount), line: index });
			pendingName = null;
			previous = null;
			continue;
		}
		if (!trailing) {
			// Header lines (address, SIRET) also land here; they never become items
			// unless a quantity line follows them.
			pendingName = { text, index };
			previous = null;
			continue;
		}
		const name = cleanName(trailing.rest);
		pendingName = null;
		if (!name) { previous = null; continue; }
		const item = makeItem(lines, [index], { name, quantity: 1, unit: null, unitPrice: trailing.amount, grossPrice: trailing.amount, vatCode: trailing.vatCode });
		items.push(item);
		previous = item;
	}
	let total: number | null = null;
	for (const pattern of TOTALS) {
		const line = lines.find(candidate => pattern.test(keyText(candidate.text)) && trailingAmount(candidate.text));
		if (line) { total = trailingAmount(line.text)!.amount; break; }
	}
	return { items, total, warnings };
}
