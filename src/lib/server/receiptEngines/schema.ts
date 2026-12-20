// The one shape every receipt engine answers in (ReceiptExtraction), as a JSON Schema
// for services that enforce it (`response_format: json_schema`) and as our own
// validator, because not every service does. No dependency: the schema is small.
import { roundMoney } from '#lib/shoppingMoney';

export type ExtractedItem = {
	name: string;
	/** Article code or EAN printed with the item. */
	code: string | null;
	/** Pieces, or kilograms when `unit` is 'kg'. */
	quantity: number;
	unit: 'kg' | null;
	unitPrice: number | null;
	/** Amount printed for the line, before its discount. */
	amount: number;
	/** Discount on this line, as a positive number (0 when none). */
	discount: number;
	/** VAT letter or rate printed with the amount. */
	vat: string | null;
	/** 0–100, when the engine gives one. */
	confidence: number | null;
	/** Short generic product name in the four app languages, without shop codes ("Pomidor", "Tomate"). */
	names?: Partial<Record<'pl' | 'fr' | 'en' | 'de', string>>;
	/** Department heading printed above the item (">> LEGUMES", "NABIAŁ"), as printed. */
	section?: string;
};

export type ReceiptExtraction = {
	storeName: string | null;
	/** "2026-12-18T19:22" or "2026-12-18". */
	purchasedAt: string | null;
	currency: string | null;
	items: ExtractedItem[];
	/** Total paid, as printed (gross / TTC / brutto). */
	total: number | null;
	/** Lines or articles the receipt says it has, when printed. */
	itemCount: number | null;
	/** Net subtotal (HT / netto), when printed. */
	subtotalHT: number | null;
	/** Receipt or transaction number ("Ticket 0325", "TRANS-NO 4711", "Beleg-Nr. 12"), never a card or phone number. */
	receiptNumber: string | null;
};

export const MAX_ITEMS = 300;
const NAME_MAX = 200;
const MONEY_MAX = 1_000_000;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, 'null'], ...extra });

/** JSON Schema of ReceiptExtraction, written for strict mode (every field required, nulls allowed). */
export const RECEIPT_EXTRACTION_SCHEMA = {
	type: 'object',
	additionalProperties: false,
	required: ['storeName', 'purchasedAt', 'currency', 'items', 'total', 'itemCount', 'subtotalHT', 'receiptNumber'],
	properties: {
		storeName: nullable('string', { description: 'Store name as printed at the top' }),
		purchasedAt: nullable('string', { description: 'Purchase date and time, YYYY-MM-DDTHH:MM or YYYY-MM-DD' }),
		currency: nullable('string', { description: 'ISO 4217 code, e.g. EUR, PLN' }),
		items: {
			type: 'array',
			maxItems: MAX_ITEMS,
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['name', 'code', 'quantity', 'unit', 'unitPrice', 'amount', 'discount', 'vat', 'confidence', 'names', 'section'],
				properties: {
					name: { type: 'string', description: 'Product name as printed' },
					code: nullable('string', { description: 'Article code or EAN printed with the item' }),
					quantity: { type: 'number', description: 'Pieces, or kilograms when unit is kg' },
					unit: nullable('string', { enum: ['kg', null] }),
					unitPrice: nullable('number'),
					amount: { type: 'number', description: 'Line amount before the line discount' },
					discount: { type: 'number', description: 'Line discount as a positive number, 0 when none' },
					vat: nullable('string', { description: 'VAT letter or rate printed with the amount' }),
					confidence: nullable('number', { description: '0 to 1' }),
					names: {
						type: ['object', 'null'],
						additionalProperties: false,
						required: ['pl', 'fr', 'en', 'de'],
						description: 'Short generic product name in Polish, French, English and German, without brand, size or shop code (e.g. Pomidor / Tomate / Tomato / Tomate)',
						properties: { pl: nullable('string'), fr: nullable('string'), en: nullable('string'), de: nullable('string') }
					},
					section: nullable('string', { description: 'Department heading printed above the item (e.g. ">> LEGUMES", "NABIAŁ", "BAKERY"), as printed; null when none' })
				}
			}
		},
		total: nullable('number', { description: 'Total paid (gross)' }),
		itemCount: nullable('integer', { description: 'Number of lines or articles printed on the receipt' }),
		subtotalHT: nullable('number', { description: 'Net subtotal, when printed' }),
		receiptNumber: nullable('string', { description: 'Receipt or transaction number as printed (Ticket, TRANS-NO, Beleg-Nr., Receipt #, Nr paragonu); never a card, phone or tax number' })
	}
} as const;

function money(value: unknown, allowNegative = true): number | null {
	let number: number;
	if (typeof value === 'number') number = value;
	else if (typeof value === 'string' && /^\s*-?\d{1,7}(?:[.,]\d{1,3})?\s*$/u.test(value)) number = Number(value.trim().replace(',', '.'));
	else return null;
	if (!Number.isFinite(number) || Math.abs(number) > MONEY_MAX || (!allowNegative && number < 0)) return null;
	return roundMoney(number);
}

function text(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	const clean = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim();
	return clean ? clean.slice(0, max) : null;
}

function item(value: unknown): ExtractedItem | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	const name = text(input.name, NAME_MAX);
	const amount = money(input.amount);
	if (!name || amount === null) return null;
	const quantityValue = money(input.quantity, false);
	const quantity = quantityValue && quantityValue > 0 && quantityValue <= 10_000 ? quantityValue : 1;
	const unit = typeof input.unit === 'string' && input.unit.trim().toLowerCase() === 'kg' ? 'kg' : null;
	const discount = Math.abs(money(input.discount) ?? 0);
	const rawConfidence = typeof input.confidence === 'number' && Number.isFinite(input.confidence) ? input.confidence : null;
	const confidence = rawConfidence === null ? null : Math.round(Math.min(1, Math.max(0, rawConfidence > 1 ? rawConfidence / 100 : rawConfidence)) * 100);
	const names: Partial<Record<'pl' | 'fr' | 'en' | 'de', string>> = {};
	if (input.names && typeof input.names === 'object' && !Array.isArray(input.names)) {
		for (const locale of ['pl', 'fr', 'en', 'de'] as const) {
			const value = text((input.names as Record<string, unknown>)[locale], 80);
			if (value && /\p{L}/u.test(value)) names[locale] = value;
		}
	}
	const section = text(input.section, 60);
	return {
		...(Object.keys(names).length ? { names } : {}),
		...(section && /\p{L}{2}/u.test(section) ? { section } : {}),
		name, amount, quantity, unit, discount, confidence,
		code: text(input.code, 40),
		unitPrice: money(input.unitPrice, false),
		vat: text(input.vat, 8)
	};
}

/**
 * A receipt number as printed, or null for what is not one: no digit, a masked card
 * number ("**** 1234", "XXXXXXXX1234"), a phone number ("+33 1 23 45 67 89",
 * "01 23 45 67 89") or a bare card-length number of 15–19 digits.
 */
export function receiptNumberOf(value: unknown): string | null {
	const clean = text(value, 64);
	if (!clean || !/\d/u.test(clean)) return null;
	if (/[*•]|X{3,}/u.test(clean)) return null;
	if (/^(?:\+\d{1,3}[\s.-]?)?\(?0?\d{1,3}\)?(?:[\s.-]\d{2,4}){3,}$/u.test(clean)) return null;
	if (/^\d{15,19}$/u.test(clean.replace(/[\s-]/gu, '')) && /[\s-]/u.test(clean)) return null;
	return clean.replace(/^(?:n[°o]|nr|#)\s*[.:#]?\s*/iu, '').slice(0, 40) || null;
}

/**
 * Checks an engine answer and turns it into a ReceiptExtraction, or null when it is
 * not one. Lenient where services differ (amounts as "12,34", confidence 0–1 or
 * 0–100, extra fields), strict where a wrong value would mislead (no name or amount
 * drops the line; a malformed date, currency or count becomes null).
 */
export function validateExtraction(value: unknown): ReceiptExtraction | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const input = value as Record<string, unknown>;
	if (!Array.isArray(input.items) || input.items.length > MAX_ITEMS) return null;
	const items = input.items.map(item).filter((entry): entry is ExtractedItem => entry !== null);
	const date = typeof input.purchasedAt === 'string' ? input.purchasedAt.trim().match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/u) : null;
	const currency = typeof input.currency === 'string' && /^[A-Za-z]{3}$/u.test(input.currency.trim()) ? input.currency.trim().toUpperCase() : null;
	const count = typeof input.itemCount === 'number' && Number.isInteger(input.itemCount) && input.itemCount > 0 && input.itemCount <= MAX_ITEMS ? input.itemCount : null;
	return {
		storeName: text(input.storeName, 120),
		purchasedAt: date ? (date[2] ? `${date[1]}T${date[2]}` : date[1]) : null,
		currency,
		items,
		total: money(input.total),
		itemCount: count,
		subtotalHT: money(input.subtotalHT),
		receiptNumber: receiptNumberOf(input.receiptNumber)
	};
}

/** The first JSON object in a model's text answer (some wrap it in ``` fences or prose). */
export function jsonFromText(answer: string): unknown {
	const trimmed = answer.trim();
	try { return JSON.parse(trimmed); } catch { /* look inside */ }
	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/u)?.[1];
	if (fenced) { try { return JSON.parse(fenced); } catch { /* fall through */ } }
	const start = trimmed.indexOf('{');
	const end = trimmed.lastIndexOf('}');
	if (start >= 0 && end > start) { try { return JSON.parse(trimmed.slice(start, end + 1)); } catch { /* not JSON */ } }
	return null;
}
