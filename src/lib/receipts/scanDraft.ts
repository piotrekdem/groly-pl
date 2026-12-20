// Editable preview of a scanned receipt (the draft from /api/shopping-hub/receipts/scan
// plus local QR hints) and its conversion to the POST /api/shopping-hub/receipts body.
// Pure functions shared by the preview component and its tests.
import { roundMoney } from '#lib/shoppingMoney';
import { piecesOf, printedCountFits, type ParsedReceipt, type ParsedReceiptItem, type PrintedCount } from './common';
import type { ReceiptQrResult } from './qr';

export type ScanMatch = { productId: string; productName: string; via: 'store_code' | 'barcode' | 'name' | 'alias' } | null;
/** Rows of the item on the prepared photo (pixels), for a picture of the row in the preview. */
export type ItemBox = { top: number; height: number };
/** A name the user already knows that is close to a doubtful read name, offered on the row. */
export type NameSuggestion = { name: string; productId: string | null };
export type ScannedItem = ParsedReceiptItem & { barcode: string | null; match: ScanMatch; box?: ItemBox | null; suggestion?: NameSuggestion | null };
/** Layout of a scanned photo, sent back on save so the store's template is learnt. */
export type ScanLayout = { storeKey: string; strategy: 'lines' | 'price_column' | 'records'; columnLeft: number | null; columnRight: number | null };
export type ScanResponse = { draft: Omit<ParsedReceipt, 'items'> & { items: ScannedItem[] }; input?: 'image' | 'pdf' | 'email' | 'html' | 'text'; layout?: ScanLayout & { fromTemplate?: boolean } };

/** Product choice of a line: a catalog product id, or NEW_PRODUCT to create one from the name. */
export const NEW_PRODUCT = '';

export type EditableLine = {
	key: string;
	name: string;
	/** Text fields, as typed (comma or dot decimals). */
	quantity: string;
	/** Price of one piece (or one kilogram when `unit` is 'kg'); the line amount follows from it. */
	unitPrice: string;
	/** Discount on the whole line. */
	discount: string;
	unit: string | null;
	barcode: string | null;
	productId: string;
	matchedVia: 'store_code' | 'barcode' | 'name' | 'alias' | null;
	lowConfidence: boolean;
	/** The receipt itself confirms the line: quantity x unit price = amount. */
	checked?: boolean;
	/** Where the line is on the photo sent for OCR, when it was a photo. */
	box?: ItemBox | null;
	/** Known name close to the read one, until taken or the name is edited. */
	suggestion?: NameSuggestion | null;
	/** An amount no source confirmed; the mark goes once the user edits the line. */
	unconfirmed?: boolean;
	/** Why the amount is marked red: see ParsedReceiptItem.unconfirmedReason. */
	unconfirmedReason?: 'arithmetic' | 'low_confidence' | 'unseen';
	/** The shop's article code read before the name ("MO88203"), kept apart from the name. */
	storeItemCode?: string | null;
	/** Generic names from the AI engine; sent with the line while its read name is kept. */
	names?: Partial<Record<'pl' | 'fr' | 'en' | 'de', string>>;
	/** Category key of the department heading printed above the line (">> LEGUMES" → 'obst'). */
	section?: string | null;
	/** A broad heading (">> EPICERIE"): only a hint, never asked about. */
	sectionBroad?: boolean;
	/** The user's answer when the chosen product has another category: keep it, or take the receipt's. */
	categoryChoice?: 'keep' | 'receipt';
	/**
	 * The line as read, to tell user edits apart and to keep the printed line amount
	 * exact while quantity and unit price are unchanged (gross null: amount not read).
	 */
	read?: LineReading | null;
};

export type LineReading = { name: string; quantity: string; unitPrice: string; discount: string; gross: number | null };

export type EditableReceipt = {
	storeName: string;
	date: string;
	time: string;
	receiptNumber: string;
	/** Currency printed on the receipt, any ISO code; the saved one must be PLN or EUR. */
	detectedCurrency: string | null;
	currency: 'PLN' | 'EUR';
	source: 'ocr' | 'qr' | 'pdf' | 'email' | 'text';
	lines: EditableLine[];
	total: number | null;
	/** Deposits charged minus returned (kaucja, Pfand, consigne): in the total, in no price. */
	deposit?: number;
	/** Lines or articles the receipt says it has ("Total 20 articles"), when printed. */
	printedCount?: PrintedCount | null;
	/** Layout of the scanned photo, learnt for its store once the receipt adds up. */
	layout?: ScanLayout | null;
	/** The date was not read: today was filled in (duplicates are looked for ±2 days around it). */
	dateGuessed?: boolean;
	/** The time was not read: 12:00 was filled in (not compared with saved receipts). */
	timeGuessed?: boolean;
	/** Language the receipt is printed in: names read from it are remembered in it. */
	language?: 'pl' | 'fr' | 'en' | 'de' | null;
};

const decimal = (value: number) => String(value).replace('.', ',');
const moneyText = (value: number) => value.toFixed(2).replace('.', ',');
/** A unit price with up to 4 decimals, at least 2 ("0,3333", "3,9823", "1,50"). */
const unitPriceText = (value: number) => value.toFixed(4).replace(/(\.\d\d\d*?)0+$/u, '$1').replace('.', ',');

/**
 * Unit price shown for a read item: the amount itself for one piece; the printed unit
 * price when quantity x unit price gives the amount; otherwise the amount / quantity.
 */
function readUnitPrice(item: ParsedReceiptItem): string {
	if (item.priceMissing) return '';
	if (item.quantity === 1 || item.quantity <= 0) return moneyText(item.grossPrice);
	if (item.unitPrice !== null && Math.abs(roundMoney(item.quantity * item.unitPrice) - item.grossPrice) < 0.015) return unitPriceText(item.unitPrice);
	return unitPriceText(item.grossPrice / item.quantity);
}
let keyCounter = 0;
export const lineKey = () => `line-${Date.now().toString(36)}-${(keyCounter++).toString(36)}`;

/**
 * The name, in the app language, a new product made from this line will show: the
 * generic name the engine or the dictionary gave the read name ("AROME VANILLE" →
 * "Aromat waniliowy"). Null for a name typed over, a catalog product, or a name
 * that is the same as the one read.
 */
export function newProductName(line: EditableLine, locale: string): string | null {
	if (line.productId !== NEW_PRODUCT || (line.read && line.read.name !== line.name)) return null;
	const name = line.names?.[locale as 'pl' | 'fr' | 'en' | 'de']?.trim();
	return name && name.toLocaleLowerCase() !== line.name.trim().toLocaleLowerCase() ? name : null;
}

/**
 * The question to ask when the chosen catalog product already has another category
 * than the receipt's department heading: both category keys, or null (a new
 * product, a broad heading, no heading, the same category, a product without one).
 */
export function categoryQuestion(line: EditableLine, productCategory: string | null | undefined): { current: string; proposed: string } | null {
	if (line.productId === NEW_PRODUCT || !line.section || line.sectionBroad || !productCategory || productCategory === line.section) return null;
	return { current: productCategory, proposed: line.section };
}

export function emptyLine(): EditableLine {
	return { key: lineKey(), name: '', quantity: '1', unitPrice: '', discount: '0,00', unit: null, barcode: null, productId: NEW_PRODUCT, matchedVia: null, lowConfidence: false };
}

/** Number typed in a field ("1,5", "2.49"); null when empty or invalid. */
export function parseDecimal(value: string): number | null {
	const text = value.trim().replace(/\s/gu, '').replace(',', '.');
	if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;
	const number = Number(text);
	return Number.isFinite(number) ? number : null;
}

/**
 * Preview state from the OCR draft and the QR codes read on the device. Polish
 * fiscal QR data fills the date, receipt number and currency and marks the
 * receipt as source 'qr'; a store link only suggests the store name. A PDF
 * e-receipt (text layer, no OCR) is saved as source 'pdf', an e-mail or HTML
 * e-receipt as source 'email'.
 */
export function editableFromScan(response: ScanResponse, qr: ReceiptQrResult[], fallbackCurrency: 'PLN' | 'EUR', now = new Date()): EditableReceipt {
	const draft = response.draft;
	const fiscal = qr.find(code => code.kind === 'pl_fiscal');
	const link = qr.find(code => code.kind === 'store_link');
	const pad = (value: number) => String(value).padStart(2, '0');
	// A date the save endpoint would refuse (misread year, future) falls back to today.
	const plausible = (value: string | null | undefined) => {
		if (!value) return null;
		const at = new Date(value.length > 10 ? value : `${value}T12:00`).getTime();
		return Number.isFinite(at) && at >= Date.UTC(2000, 0, 1) && at <= now.getTime() + 86400000 ? value : null;
	};
	const purchasedAt = plausible(draft.purchasedAt) ?? plausible(fiscal?.kind === 'pl_fiscal' ? fiscal.purchasedAt : null);
	const date = purchasedAt?.slice(0, 10) ?? `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
	const time = purchasedAt && purchasedAt.length > 10 ? purchasedAt.slice(11, 16) : '12:00';
	const detectedCurrency = draft.currency ?? (fiscal ? 'PLN' : null);
	const currency = detectedCurrency === 'PLN' || detectedCurrency === 'EUR' ? detectedCurrency : fallbackCurrency;
	return {
		storeName: draft.storeName ?? (link?.kind === 'store_link' ? link.storeChain ?? '' : ''),
		date, time,
		dateGuessed: !purchasedAt,
		...(draft.language ? { language: draft.language } : {}),
		timeGuessed: !(purchasedAt && purchasedAt.length > 10),
		receiptNumber: draft.receiptNumber ?? (fiscal?.kind === 'pl_fiscal' ? fiscal.receiptNumber ?? '' : ''),
		detectedCurrency,
		currency,
		source: response.input === 'pdf' ? 'pdf' : response.input === 'email' || response.input === 'html' ? 'email' : response.input === 'text' ? 'text' : fiscal ? 'qr' : 'ocr',
		total: draft.total ?? (fiscal?.kind === 'pl_fiscal' ? fiscal.total : null),
		deposit: draft.deposit ?? 0,
		printedCount: draft.printedCount ?? null,
		layout: response.layout ? { storeKey: response.layout.storeKey, strategy: response.layout.strategy, columnLeft: response.layout.columnLeft, columnRight: response.layout.columnRight } : null,
		lines: draft.items.map(item => {
			const quantity = decimal(item.quantity);
			// An amount the receipt prints but OCR could not read: left empty to fill in.
			const unitPrice = readUnitPrice(item);
			const discount = moneyText(item.discount);
			return {
			key: lineKey(),
			name: item.name,
			quantity,
			unitPrice,
			discount,
			unit: item.unit,
			barcode: item.barcode,
			productId: item.match?.productId ?? NEW_PRODUCT,
			matchedVia: item.match?.via ?? null,
			lowConfidence: item.lowConfidence,
			checked: item.arithmetic === 'ok',
			box: item.box ?? null,
			suggestion: item.suggestion ?? null,
			...(item.unconfirmed && !item.priceMissing ? { unconfirmed: true, unconfirmedReason: item.unconfirmedReason ?? 'unseen' } : {}),
			...(item.names && Object.keys(item.names).length ? { names: item.names } : {}),
			...(item.storeItemCode ? { storeItemCode: item.storeItemCode } : {}),
			...(item.section ? { section: item.section, ...(item.sectionBroad ? { sectionBroad: true } : {}) } : {}),
			read: { name: item.name, quantity, unitPrice, discount, gross: item.priceMissing ? null : item.grossPrice }
			};
		})
	};
}

/** Takes the suggested name; its product too, when the line has none chosen. */
export function takeSuggestion(line: EditableLine): void {
	if (!line.suggestion) return;
	line.name = line.suggestion.name;
	if (line.suggestion.productId && line.productId === NEW_PRODUCT) {
		line.productId = line.suggestion.productId;
		line.matchedVia = 'name';
	}
	line.suggestion = null;
}

export type LineStatus = 'ok' | 'check' | 'unconfirmed' | 'missing';

/** Whether the user changed the name, quantity, unit price or discount of a read line. */
export function lineEdited(line: EditableLine): boolean {
	const read = line.read;
	if (!read) return false;
	return line.name !== read.name || line.quantity !== read.quantity || line.unitPrice !== read.unitPrice || line.discount !== read.discount;
}

/**
 * Amount of the line before its discount: quantity x unit price, rounded to cents.
 * While quantity and unit price are as read, the amount printed on the receipt
 * (the unit price shown may be rounded). null when either field is invalid.
 */
export function lineGross(line: EditableLine): number | null {
	const quantity = parseDecimal(line.quantity);
	const unitPrice = parseDecimal(line.unitPrice);
	if (quantity === null || quantity <= 0 || unitPrice === null) return null;
	const read = line.read;
	if (read && read.gross !== null && line.quantity === read.quantity && line.unitPrice === read.unitPrice) return read.gross;
	return roundMoney(quantity * unitPrice);
}

/**
 * Traffic light of a preview line: missing (red) while it has no valid price,
 * unconfirmed (red, dashed) while an engine amount that nothing confirmed is unchanged,
 * check (yellow) when the reading was uncertain or restored, ok (green) otherwise.
 * A line the user corrected by hand is theirs: it loses the yellow and red marks.
 */
export function lineStatus(line: EditableLine): LineStatus {
	if (parseDecimal(line.unitPrice) === null) return 'missing';
	if (lineEdited(line)) return 'ok';
	if (line.unconfirmed) return 'unconfirmed';
	return line.lowConfidence ? 'check' : 'ok';
}

export type LineProblem = 'name' | 'quantity' | 'price' | 'discount';

/** Problems of one line, in the order they are shown. */
export function lineProblems(line: EditableLine): LineProblem[] {
	const problems: LineProblem[] = [];
	if (!line.name.trim()) problems.push('name');
	const quantity = parseDecimal(line.quantity);
	if (quantity === null || quantity <= 0) problems.push('quantity');
	if (parseDecimal(line.unitPrice) === null) problems.push('price');
	// With an invalid quantity, the discount is still checked against one piece.
	const gross = lineGross(line) ?? parseDecimal(line.unitPrice);
	const discount = line.discount.trim() ? parseDecimal(line.discount) : 0;
	if (discount === null || (gross !== null && roundMoney(discount) > roundMoney(gross))) problems.push('discount');
	return problems;
}

/** Amount paid for a line (quantity x unit price minus discount), or null when invalid. */
export function linePaid(line: EditableLine): number | null {
	const gross = lineGross(line);
	const discount = line.discount.trim() ? parseDecimal(line.discount) : 0;
	if (gross === null || discount === null || roundMoney(discount) > gross) return null;
	return roundMoney(gross - discount);
}

/** Whether the lines plus deposits differ from the printed total by a cent or more. */
export function totalDiffers(receipt: EditableReceipt): boolean {
	return receipt.total !== null && Math.abs(receipt.total - editableTotal(receipt) - (receipt.deposit ?? 0)) >= 0.01;
}

/** Whether the lines differ from the item count printed on the receipt. */
export function countDiffers(receipt: EditableReceipt): boolean {
	const count = receipt.printedCount;
	if (!count || !receipt.lines.length) return false;
	return !printedCountFits(count, receipt.lines.map(line => ({ quantity: parseDecimal(line.quantity) ?? 1, unit: line.unit === 'kg' ? 'kg' as const : null })));
}

/**
 * What keeps a receipt from adding up: the difference to the printed total and the
 * printed count against the lines. null when it adds up (or prints neither), and
 * then it can be saved with one click; otherwise only after a second confirmation.
 */
/**
 * `read` is what the gate compared with the printed count: the pieces of all lines
 * for an articles count ("Total 20 articles"), the number of lines otherwise.
 */
export type SaveGate = { totalDifference: number | null; printedCount: number | null; read: number };
export function saveGate(receipt: EditableReceipt): SaveGate | null {
	const total = totalDiffers(receipt) ? roundMoney(receipt.total! - editableTotal(receipt) - (receipt.deposit ?? 0)) : null;
	const count = countDiffers(receipt) ? receipt.printedCount!.value : null;
	if (total === null && count === null) return null;
	const { lines, pieces } = editableCount(receipt);
	return { totalDifference: total, printedCount: count, read: receipt.printedCount?.kind === 'articles' ? pieces : lines };
}

/** Lines and pieces of the preview (a weighed line counts as one piece), as the printed count does. */
export function editableCount(receipt: EditableReceipt): { lines: number; pieces: number } {
	const items = receipt.lines.map(line => ({ quantity: parseDecimal(line.quantity) ?? 1, unit: line.unit === 'kg' ? 'kg' as const : null }));
	return { lines: items.length, pieces: piecesOf(items) };
}

export function editableTotal(receipt: EditableReceipt): number {
	return roundMoney(receipt.lines.reduce((sum, line) => sum + (linePaid(line) ?? 0), 0));
}

/** Body for POST /api/shopping-hub/receipts; null when a line still has a problem. */
export function savePayload(receipt: EditableReceipt, clientRequestId: string) {
	if (!receipt.lines.length || receipt.lines.some(line => lineProblems(line).length)) return null;
	const purchasedAt = new Date(`${receipt.date}T${receipt.time || '12:00'}`).getTime();
	if (!Number.isFinite(purchasedAt)) return null;
	return {
		clientRequestId,
		source: receipt.source,
		storeName: receipt.storeName.trim() || null,
		receiptNumber: receipt.receiptNumber.trim().slice(0, 64) || null,
		purchasedAt,
		currency: receipt.currency,
		...(receipt.language ? { language: receipt.language } : {}),
		// A layout is learnt only from a receipt whose lines add up to its total.
		...(receipt.layout && receipt.total !== null && !totalDiffers(receipt) ? { layout: receipt.layout } : {}),
		items: receipt.lines.map(line => ({
			name: line.name.trim(),
			quantity: parseDecimal(line.quantity)!,
			// The save contract: price is the whole line before its discount.
			price: lineGross(line)!,
			discount: roundMoney(line.discount.trim() ? parseDecimal(line.discount)! : 0),
			unit: line.unit,
			barcode: line.barcode,
			...(line.productId !== NEW_PRODUCT ? { productId: line.productId } : {}),
			...(line.storeItemCode ? { storeItemCode: line.storeItemCode } : {}),
			// "Keep the current category" answered on the preview: the heading is not sent at all.
			...(line.section && line.categoryChoice !== 'keep' ? {
				section: line.section,
				...(line.sectionBroad ? { sectionBroad: true } : {}),
				...(line.categoryChoice === 'receipt' && line.productId !== NEW_PRODUCT ? { useSection: true } : {})
			} : {}),
			// The engine's generic names describe the name it read, not one typed over it.
			...(line.names && line.productId === NEW_PRODUCT && (!line.read || line.read.name === line.name) ? { names: line.names } : {})
		}))
	};
}

/** A UUID for one open preview: retried saves of the same preview reuse it. */
export function newClientRequestId(): string {
	const cryptoApi = globalThis.crypto;
	if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
	// Plain HTTP on a local network has no randomUUID: build a v4 UUID by hand.
	const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type StoredReceipt = {
	id: string; storeName: string | null; purchasedAt: number; total: number | null; currency: string; receiptNumber?: string | null;
	/** Lines saved for the receipt, and the lines themselves for their pieces (both optional). */
	itemCount?: number; items?: Array<{ quantity?: number; unit?: string | null; [field: string]: unknown }>;
};

const storeKey = (value: string | null) => (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Receipt number compared without spaces, separators, case or leading zeros. */
export const receiptNumberKey = (value: string | null | undefined) =>
	(value ?? '').normalize('NFKC').toLocaleUpperCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/^0+(?=\p{N})/u, '');

const pad2 = (value: number) => String(value).padStart(2, '0');
const localDay = (at: Date) => `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
const dayNumber = (day: string) => Math.round(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86_400_000);
const minuteOfDay = (time: string) => /^\d{2}:\d{2}/u.test(time) ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : null;

/** What a saved receipt shares with the one in the preview. */
/** 'dateApprox': the date was not read and today was filled in, so it matches only ±2 days, as a guess. */
export type DuplicateField = 'receiptNumber' | 'date' | 'dateApprox' | 'time' | 'count' | 'total';
export type SimilarReceipt = StoredReceipt & { matched: DuplicateField[] };

/** Days around a guessed date (today filled in) and minutes around a read time that still count as the same. */
export const DUPLICATE_DAY_WINDOW = 2;
export const DUPLICATE_MINUTE_WINDOW = 5;

/** The fields of a saved receipt that match the preview (the store is checked apart). */
export function duplicateFields(receipt: EditableReceipt, candidate: StoredReceipt): DuplicateField[] {
	const matched: DuplicateField[] = [];
	const number = receiptNumberKey(receipt.receiptNumber);
	const candidateNumber = receiptNumberKey(candidate.receiptNumber);
	if (number && candidateNumber && number === candidateNumber) matched.push('receiptNumber');
	const at = new Date(candidate.purchasedAt);
	if (/^\d{4}-\d{2}-\d{2}$/u.test(receipt.date)) {
		const days = Math.abs(dayNumber(localDay(at)) - dayNumber(receipt.date));
		if (receipt.dateGuessed ? days <= DUPLICATE_DAY_WINDOW : days === 0) matched.push(receipt.dateGuessed ? 'dateApprox' : 'date');
	}
	const minute = receipt.timeGuessed ? null : minuteOfDay(receipt.time);
	if (minute !== null) {
		const gap = Math.abs(at.getHours() * 60 + at.getMinutes() - minute);
		if (Math.min(gap, 1440 - gap) <= DUPLICATE_MINUTE_WINDOW) matched.push('time');
	}
	const { lines, pieces } = editableCount(receipt);
	const candidatePieces = candidate.items ? piecesOf(candidate.items.map(item => ({ quantity: item.quantity ?? 1, unit: item.unit === 'kg' ? 'kg' as const : null }))) : null;
	if (lines > 0 && ((candidate.itemCount !== undefined && candidate.itemCount === lines) || (candidatePieces !== null && candidatePieces === pieces))) matched.push('count');
	const totals = [receipt.total, receipt.lines.length ? editableTotal(receipt) : null].filter((value): value is number => value !== null);
	if (candidate.total !== null && candidate.currency === receipt.currency && totals.some(value => Math.abs(value - candidate.total!) <= 0.01 + 1e-9)) matched.push('total');
	return matched;
}

/**
 * Saved receipts that look like the one in the preview, compared live (after an AI
 * engine replaced the draft and after every edit), only within the same store
 * (a store missing on either side does not rule it out):
 * - the same receipt number (spaces, separators and case aside), or
 * - at least 3 of: the date (±2 days when the date was not read), the time
 *   (±5 minutes when both are known), the number of lines or pieces, the total
 *   (printed or the sum of the lines, ±0,01).
 * Two receipts that both carry a number and the numbers differ are not the same
 * receipt. Shown as a warning that names the matching fields; it never blocks the save.
 */
export function similarReceipts(receipt: EditableReceipt, stored: StoredReceipt[]): SimilarReceipt[] {
	const store = storeKey(receipt.storeName);
	const number = receiptNumberKey(receipt.receiptNumber);
	return stored.flatMap(candidate => {
		if (store && candidate.storeName && storeKey(candidate.storeName) !== store) return [];
		const candidateNumber = receiptNumberKey(candidate.receiptNumber);
		if (number && candidateNumber && number !== candidateNumber) return [];
		const matched = duplicateFields(receipt, candidate);
		const others = matched.filter(field => field !== 'receiptNumber').length;
		return matched.includes('receiptNumber') || others >= 3 ? [{ ...candidate, matched }] : [];
	}).sort((a, b) => b.matched.length - a.matched.length);
}
