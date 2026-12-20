// Shared parts of the receipt text parser (any country; rules for PL, FR, EN and DE
// receipts plus a general fallback). Pure functions: they work on OCR text lines and
// call no external service.
import { roundMoney } from '#lib/shoppingMoney';
import { MONTH_NAMES, NOT_PURCHASE_DATE, PURCHASE_DATE_HINT } from './keywords';

/** ISO 3166 alpha-2 code ("PL", "FR", "DE", "GB"...); any country is accepted. */
export type ReceiptCountry = string;
/** ISO 4217 code ("PLN", "EUR", "GBP", "USD"...); any currency is accepted. */
export type ReceiptCurrency = string;
/** Language of the receipt's keywords, one of the app languages. */
export type ReceiptLanguage = 'pl' | 'fr' | 'en' | 'de';

/**
 * One OCR line; `confidence` (0–100) comes from the Tesseract TSV and `height` is
 * the median height of its words in pixels (the store name is usually printed larger).
 */
export type ReceiptTextLine = { text: string; confidence?: number | null; height?: number | null; words?: ReceiptWord[] };

/** A word box from OCR, in pixels of the image read (used to find columns). */
export type ReceiptWord = { text: string; confidence: number; left: number; top: number; width: number; height: number };

export type ParsedReceiptItem = {
	name: string;
	/** Pieces, or kilograms when `unit` is 'kg'. */
	quantity: number;
	unit: 'kg' | null;
	/** Price of one piece or one kilogram, when printed. */
	unitPrice: number | null;
	/** Amount before discounts. */
	grossPrice: number;
	/** Sum of discounts on this line (a positive number). */
	discount: number;
	/** Amount actually paid: grossPrice - discount. */
	price: number;
	/** VAT letter or number printed after the amount (not part of the name). */
	vatCode: string | null;
	/** Lowest OCR confidence of the lines this item was read from, or null for plain text. */
	confidence: number | null;
	/** Indexes of the source lines (for highlighting in the preview). */
	lines: number[];
	/** Low OCR confidence or a line read with noise around it: to be checked by the user. */
	lowConfidence: boolean;
	/**
	 * The receipt prints an amount for this item but it could not be read: the
	 * preview leaves the price empty for the user to fill in (grossPrice is 0).
	 */
	priceMissing?: boolean;
	/** Article code or EAN printed with the item on table receipts ("MO88203", "3410532200668"). */
	code?: string | null;
	/**
	 * Quantity x unit price = amount on receipts that print all three: 'ok' when it
	 * holds, 'restored' when a misread number was rebuilt from the other two,
	 * 'failed' when it does not hold. null when not checked.
	 */
	arithmetic?: 'ok' | 'restored' | 'failed' | null;
	/**
	 * An engine reading whose amount is neither on the photo (as the OCR read it) nor
	 * follows from quantity x unit price: shown apart in the preview, to check first.
	 */
	unconfirmed?: boolean;
	/** Why it is marked: a quantity x unit price that contradicts it, a low engine confidence, or seen by nothing. */
	unconfirmedReason?: 'arithmetic' | 'low_confidence' | 'unseen';
	/** Short generic names an AI engine gave in the same reading ("Pomidor", "Tomate"...). */
	names?: Partial<Record<ReceiptLanguage, string>>;
	/** The shop's own article code cut from the front of the name ("MO88203"), never an EAN. */
	storeItemCode?: string | null;
	/** Category key of the department heading printed above it (">> LEGUMES" → 'obst'). */
	section?: string | null;
	/** The heading is a broad one (">> EPICERIE"): the product's own rules win. */
	sectionBroad?: boolean;
};

export type ReceiptWarning =
	| { code: 'total_mismatch'; total: number; itemsTotal: number; difference: number }
	| { code: 'total_missing' }
	| { code: 'date_missing' }
	| { code: 'country_unknown' }
	| { code: 'no_items' }
	| { code: 'low_confidence'; lines: number[] }
	| { code: 'discount_without_item'; amount: number; line: number }
	/** The receipt prints how many lines or articles it has, and the items read differ. */
	| { code: 'item_count_mismatch'; printed: number; kind: PrintedCountKind; items: number };

/** 'lines': item lines ("Nombre de lignes: 22"); 'articles': pieces or lines ("Total 20 articles"). */
export type PrintedCountKind = 'lines' | 'articles';
/** Item count printed on the receipt. */
export type PrintedCount = { kind: PrintedCountKind; value: number };

export type ParsedReceipt = {
	/** Country hint; null when nothing on the receipt points to one (never a reason to reject it). */
	country: ReceiptCountry | null;
	language: ReceiptLanguage | null;
	currency: ReceiptCurrency | null;
	/** Known chain ("Biedronka") or the first header line, as printed. */
	storeName: string | null;
	storeChain: string | null;
	/** Local purchase date and time without a time zone: "2026-12-18T19:22" or "2026-12-18". */
	purchasedAt: string | null;
	/**
	 * Receipt / transaction number ("Ticket 1234", "TRANS-NO: 0110", "Beleg-Nr. 77",
	 * "Receipt #12") or the transaction barcode digits. A hint against saving the same
	 * receipt twice, never a product EAN.
	 */
	receiptNumber: string | null;
	items: ParsedReceiptItem[];
	/** Total printed on the receipt. */
	total: number | null;
	/** Sum of item prices after discounts. */
	itemsTotal: number;
	/**
	 * Deposits (kaucja, Pfand, consigne) charged minus returned: part of the total,
	 * never of a product price. 0 when the receipt has none.
	 */
	deposit?: number;
	/** Layout strategy that read the items: one per line, by the price column, or as records. */
	strategy?: 'lines' | 'price_column' | 'records';
	/** Item lines or articles counted by the receipt itself, when printed. */
	printedCount?: PrintedCount | null;
	warnings: ReceiptWarning[];
};

/** Lines below this OCR confidence are flagged for checking in the preview. */
export const LOW_CONFIDENCE = 60;

export function normalizeLines(input: ReceiptTextLine[] | string): ReceiptTextLine[] {
	const lines: ReceiptTextLine[] = typeof input === 'string' ? input.split(/\r?\n/).map(text => ({ text })) : input;
	return lines.map(line => ({
		text: line.text.replace(/\s+/g, ' ').trim(), confidence: line.confidence ?? null,
		...(line.height ? { height: line.height } : {}), ...(line.words?.length ? { words: line.words } : {})
	}));
}

/** Upper-case, without diacritics, for keyword tests ("RÉDUCTION" -> "REDUCTION", "SPRZEDAŻ" -> "SPRZEDAZ"). */
export function keyText(value: string): string {
	return value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toUpperCase();
}

// An amount with two decimals, optional thousands separator and sign: "7,99", "-1,00", "1 234,56", "12.50".
const AMOUNT = String.raw`-?\d{1,3}(?:[ \u00a0]\d{3})*[.,]\d{2}|-?\d+[.,]\d{2}`;
export const AMOUNT_SOURCE = AMOUNT;

/** Parses one amount ("1 234,56", "-1,00", "7.99"); null when it is not an amount. */
export function parseAmount(value: string): number | null {
	const match = value.trim().match(new RegExp(`^(${AMOUNT})$`, 'u'));
	if (!match) return null;
	const amount = Number(match[1].replace(/[ \u00a0]/g, '').replace(',', '.'));
	return Number.isFinite(amount) ? roundMoney(amount) : null;
}

/** Parses a quantity ("2", "1,234", "0.532"). */
export function parseQuantity(value: string): number | null {
	const match = value.trim().match(/^(\d+(?:[.,]\d{1,3})?)$/u);
	if (!match) return null;
	const amount = Number(match[1].replace(',', '.'));
	return Number.isFinite(amount) && amount > 0 ? amount : null;
}

// Currency printed next to an amount, before or after it.
export const CURRENCY_MARK = String.raw`(?:€|EUR|PLN|zł|ZL|£|GBP|\$|USD|CHF)`;
// The amount never starts inside a longer number: "3410532200668 479,90" is the
// EAN 3410532200668 and 479,90, not 668 479,90.
const TRAILING_AMOUNT = new RegExp(String.raw`^(.*?)\s*(-\s?)?(?:[€£$]\s?)?(?<!\d)(${AMOUNT})\s*${CURRENCY_MARK}?\s*\*?\s*([A-ZÀ]|[0-9])?\s*\*?$`, 'iu');

/**
 * Splits a trailing amount and VAT code off a line: "MASLO 7,99A" -> name "MASLO",
 * amount 7.99, vat "A". OCR often reads the VAT letter C as "0" or "O" ("4,310"),
 * so one extra character after two decimals is taken as the VAT code.
 */
export function trailingAmount(text: string): { rest: string; amount: number; vatCode: string | null } | null {
	const match = text.match(TRAILING_AMOUNT);
	if (!match) return null;
	const parsed = parseAmount(match[3]);
	if (parsed === null) return null;
	// "-£0.45": the sign printed before the currency symbol.
	const amount = match[2] && parsed > 0 ? -parsed : parsed;
	const rawVat = match[4]?.toUpperCase().replace('À', 'A') ?? null;
	// A misread letter: 0/O -> C (the most common reduced rate on Polish receipts), 8 -> B.
	const vatCode = rawVat === '0' || rawVat === 'O' ? 'C' : rawVat === '8' ? 'B' : rawVat;
	return { rest: match[1].trim(), amount, vatCode };
}

const MONTHS_OK = (month: number) => month >= 1 && month <= 12;
const DAYS_OK = (day: number) => day >= 1 && day <= 31;
const pad = (value: number) => String(value).padStart(2, '0');

/**
 * OCR digit look-alikes inside a date or time ("O5/l2/2026", "18:O7"): O -> 0,
 * l / I / | -> 1, only in tokens made of digits and date separators.
 */
export function fixDateDigits(text: string): string {
	return text.replace(/(?<![\p{L}\d])[\dOoIl|]{1,4}(?:[-./:h][\dOoIl|]{1,4}){1,2}(?![\p{L}\d])/gu, token =>
		(token.match(/\d/gu)?.length ?? 0) >= 3 ? token.replace(/[Oo]/gu, '0').replace(/[Il|]/gu, '1') : token);
}

const MONTH_OF = new Map(MONTH_NAMES.flatMap((names, index) => names.map(name => [name, index + 1] as const)));
const MONTH_WORD = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|');
// "19 décembre 2026", "19. Dezember 2026", "19 grudnia 2026 r.", "19 Dec 2026"
const DAY_MONTH_YEAR = new RegExp(String.raw`(?<!\d)(\d{1,2})\.?\s*(${MONTH_WORD})\.?\s+(20\d{2})(?!\d)`, 'u');
// "December 19, 2026", "Dec 19 2026"
const MONTH_DAY_YEAR = new RegExp(String.raw`\b(${MONTH_WORD})\.?\s+(\d{1,2}),?\s+(20\d{2})(?!\d)`, 'u');

/** A date written with the month as a word, on key text; null when there is none. */
export function wordDate(key: string): { year: number; month: number; day: number; text: string } | null {
	const dayFirst = key.match(DAY_MONTH_YEAR);
	if (dayFirst) return { day: Number(dayFirst[1]), month: MONTH_OF.get(dayFirst[2])!, year: Number(dayFirst[3]), text: dayFirst[0] };
	const monthFirst = key.match(MONTH_DAY_YEAR);
	if (monthFirst) return { day: Number(monthFirst[2]), month: MONTH_OF.get(monthFirst[1])!, year: Number(monthFirst[3]), text: monthFirst[0] };
	return null;
}

/**
 * Finds the purchase date and time in the receipt. Accepts "2026-12-18",
 * "18-12-2026", "18.12.2026", "18/12/2026", "18/12/26" and a time "19:22",
 * "19:22:05" or "19h22" on the same line or the next one. Dates of offers and
 * best-before dates are skipped; a date with a time, or on a header line
 * ("Ticket 0325 Caisse 002 le 05/12/2026 à 18h07"), wins over a bare date.
 */
export function findPurchaseDate(lines: ReceiptTextLine[]): string | null {
	const timeIn = (text: string) => {
		const time = fixDateDigits(text).match(/(?<!\d)([01]?\d|2[0-3])[:h]([0-5]\d)(?::[0-5]\d)?(?!\d)(?:\s*([AaPp])\.?\s?[Mm]\b)?/u);
		if (!time) return null;
		let hour = Number(time[1]);
		// "5:15 PM" / "12:30 AM"
		if (time[3] && hour <= 12) hour = /p/iu.test(time[3]) ? (hour % 12) + 12 : hour % 12;
		return `${pad(hour)}:${time[2]}`;
	};
	let best: { value: string; score: number } | null = null;
	for (const [index, line] of lines.entries()) {
		const text = fixDateDigits(line.text);
		let year: number | null = null, month = 0, day = 0;
		const iso = text.match(/(?<!\d)(20\d{2})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/u);
		const european = text.match(/(?<!\d)(\d{1,2})[-./](\d{1,2})[-./](20\d{2}|\d{2})(?!\d)/u);
		const words = iso || european ? null : wordDate(keyText(text));
		if (iso) { year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]); }
		else if (european) { day = Number(european[1]); month = Number(european[2]); year = Number(european[3].length === 2 ? `20${european[3]}` : european[3]); }
		else if (words) ({ year, month, day } = words);
		if (year === null || !MONTHS_OK(month) || !DAYS_OK(day)) continue;
		const key = keyText(text);
		if (NOT_PURCHASE_DATE.test(key)) continue;
		const date = `${year}-${pad(month)}-${pad(day)}`;
		const sameLine = timeIn(text.replace(iso?.[0] ?? european?.[0] ?? '', ' '));
		const nextLine = sameLine ? null : timeIn(lines[index + 1]?.text ?? '');
		const time = sameLine ?? nextLine;
		const score = (sameLine ? 3 : nextLine ? 1 : 0) + (PURCHASE_DATE_HINT.test(key) ? 2 : 0);
		if (!best || score > best.score) best = { value: time ? `${date}T${time}` : date, score };
	}
	return best?.value ?? null;
}

/**
 * Weight typos OCR makes at the end of a name token: a "G" read as "q" ("330q")
 * or as "6" ("2466" for "246G"). Only on photos (`parseReceiptText` with `ocr`),
 * only in upper-case names, and never for a year ("BORDEAUX 2016").
 */
export function fixWeightTypos(name: string): string {
	const tokens = name.split(' ');
	const letters = tokens.filter(token => !/^\d+[qQ6]$/u.test(token)).join('').replace(/[^\p{L}]/gu, '');
	const upper = letters.length >= 3 && letters === letters.toLocaleUpperCase();
	return tokens.map((token, index) => {
		const next = tokens[index + 1] ?? '';
		if (index === 0 || /^(?:G|KG|MG|L|ML|CL|X)$/iu.test(next)) return token;
		if (/^\d{2,4}[qQ]$/u.test(token)) return `${token.slice(0, -1)}G`;
		if (upper && index >= tokens.length - 3 && /^\d{3,4}6$/u.test(token) && !/^(?:19|20)\d6$/u.test(token)) return `${token.slice(0, -1)}G`;
		return token;
	}).join(' ');
}

export function lineConfidence(lines: ReceiptTextLine[], indexes: number[]): number | null {
	const values = indexes.map(index => lines[index]?.confidence).filter((value): value is number => typeof value === 'number');
	return values.length ? Math.min(...values) : null;
}

export function makeItem(lines: ReceiptTextLine[], indexes: number[], fields: { name: string; quantity: number; unit: 'kg' | null; unitPrice: number | null; grossPrice: number; vatCode: string | null }, noisy = false): ParsedReceiptItem {
	const item: ParsedReceiptItem = { ...fields, discount: 0, price: fields.grossPrice, confidence: lineConfidence(lines, indexes), lines: indexes, lowConfidence: noisy };
	if (noisy) NOISY_ITEMS.add(item);
	return item;
}

/** Items read from a line with OCR noise around the amount (all their lines are flagged). */
export const NOISY_ITEMS = new WeakSet<ParsedReceiptItem>();

/**
 * Item a discount line belongs to: the item named after the keyword
 * ("Rabat MASLO -1,00" -> the latest item whose name starts with "MASLO"),
 * otherwise the item printed just before the discount.
 */
export function discountTarget(items: ParsedReceiptItem[], discountText: string, keyword: RegExp): ParsedReceiptItem | undefined {
	const rest = keyText(trailingAmount(discountText)?.rest ?? discountText).replace(keyword, ' ').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim();
	const words = rest.split(/\s+/).filter(word => word.length >= 3 && /\p{L}/u.test(word));
	// The latest item sharing the most words with the discount line.
	let best: ParsedReceiptItem | undefined;
	let bestScore = 0;
	for (let index = items.length - 1; index >= 0; index--) {
		const name = keyText(items[index].name);
		const score = words.filter(word => name.includes(word)).length;
		if (score > bestScore) { best = items[index]; bestScore = score; }
	}
	return best ?? items[items.length - 1];
}

/** Subtracts a discount (given as a positive or negative amount) from an item. */
export function applyDiscount(item: ParsedReceiptItem, amount: number, line: number) {
	item.discount = roundMoney(item.discount + Math.abs(amount));
	item.price = roundMoney(item.grossPrice - item.discount);
	item.lines.push(line);
}

/** Cleans OCR noise around a product name: separators, stray asterisks, double spaces. */
export function cleanName(value: string): string {
	return value.replace(/^[\s*.:;#=|?~»>-]+|[\s*.:;#=|(\[{?~-]+$/gu, '').replace(/\s{2,}/g, ' ').trim();
}

/** Totals check and warnings shared by both countries. */
export function finishReceipt(receipt: Omit<ParsedReceipt, 'itemsTotal' | 'warnings'>, lines: ReceiptTextLine[], extraWarnings: ReceiptWarning[] = []): ParsedReceipt {
	const itemsTotal = roundMoney(receipt.items.reduce((sum, item) => sum + item.price, 0));
	const warnings: ReceiptWarning[] = [...extraWarnings];
	if (!receipt.country) warnings.push({ code: 'country_unknown' });
	if (!receipt.items.length) warnings.push({ code: 'no_items' });
	if (!receipt.purchasedAt) warnings.push({ code: 'date_missing' });
	if (receipt.total === null) warnings.push({ code: 'total_missing' });
	else if (receipt.items.length && Math.abs(receipt.total - itemsTotal - (receipt.deposit ?? 0)) >= 0.01) {
		warnings.push({ code: 'total_mismatch', total: receipt.total, itemsTotal, difference: roundMoney(receipt.total - itemsTotal - (receipt.deposit ?? 0)) });
	}
	const count = receipt.printedCount ?? null;
	if (count && receipt.items.length && !printedCountFits(count, receipt.items)) {
		warnings.push({ code: 'item_count_mismatch', printed: count.value, kind: count.kind, items: receipt.items.length });
	}
	for (const item of receipt.items) if (item.confidence !== null && item.confidence < LOW_CONFIDENCE) item.lowConfidence = true;
	const low = [...new Set(receipt.items.flatMap(item => item.lowConfidence ? item.lines.filter(index => NOISY_ITEMS.has(item) || (lines[index]?.confidence ?? 100) < LOW_CONFIDENCE) : []))]
		.sort((a, b) => a - b);
	if (low.length) warnings.push({ code: 'low_confidence', lines: low });
	return { ...receipt, itemsTotal, warnings };
}

/** Pieces bought: whole quantities count as pieces, a weighed item counts once. */
export function piecesOf(items: Array<Pick<ParsedReceiptItem, 'quantity' | 'unit'>>): number {
	return items.reduce((sum, item) => sum + (item.unit === 'kg' || !Number.isInteger(item.quantity) ? 1 : item.quantity), 0);
}

/**
 * Whether the items read agree with the count printed on the receipt. "Articles"
 * means pieces on most receipts (E.Leclerc: 2 burgers count twice) and lines on
 * others, so either is accepted; "lines" must match the lines.
 */
export function printedCountFits(count: PrintedCount, items: Array<Pick<ParsedReceiptItem, 'quantity' | 'unit'>>): boolean {
	if (count.kind === 'lines') return items.length === count.value;
	return items.length === count.value || piecesOf(items) === count.value;
}
