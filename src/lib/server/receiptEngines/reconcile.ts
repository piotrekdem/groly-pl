// An engine reading checked against what the built-in OCR saw on the same photo.
// A model can be confidently wrong; OCR rarely invents a number that is not printed.
// The result has the shape of the built-in parser's draft, so the preview, the
// save gate and the row statuses work the same for every engine.
import { departmentOf, departmentsByText } from '#lib/receipts/sections';
import { roundMoney } from '#lib/shoppingMoney';
import { LOW_CONFIDENCE, finishReceipt, piecesOf, printedCountFits, type ParsedReceipt, type ParsedReceiptItem, type ReceiptTextLine } from '#lib/receipts/index';
import type { ReceiptExtraction } from './schema';

const cents = (value: number) => Math.round(value * 100);

/** An engine amount at least this sure (0–100) counts as confirmed, also when the OCR missed its row. */
export const HIGH_CONFIDENCE = 80;

/** Every amount printed on the photo, as the OCR read it (in cents). */
export function ocrAmounts(lines: Array<Pick<ReceiptTextLine, 'text'>>): Set<number> {
	const amounts = new Set<number>();
	for (const line of lines) {
		for (const match of line.text.matchAll(/(?<![\d.,])-?\d{1,6}[.,]\d{2}(?![\d])/gu)) {
			amounts.add(Math.abs(cents(Number(match[0].replace(',', '.')))));
		}
	}
	return amounts;
}

/** The reading adds up: items, a total that matches them, the printed count, no empty amount. */
export function readingComplete(draft: ParsedReceipt): boolean {
	return draft.items.length > 0 && draft.total !== null && !draft.items.some(item => item.priceMissing)
		&& !draft.warnings.some(warning => warning.code === 'total_mismatch' || warning.code === 'item_count_mismatch' || warning.code === 'total_missing');
}

/** How good a reading is: it adds up, how far its items are from the total, how far from the printed count. */
export type ReadingQuality = { closes: boolean; items: number; difference: number | null; countGap: number | null };

export function readingQuality(draft: ParsedReceipt): ReadingQuality {
	const itemsTotal = roundMoney(draft.items.reduce((sum, item) => sum + item.price, 0));
	const difference = draft.total === null ? null : Math.abs(roundMoney(draft.total - itemsTotal - (draft.deposit ?? 0)));
	const count = draft.printedCount;
	let countGap: number | null = null;
	if (count) {
		const lines = Math.abs(draft.items.length - count.value);
		countGap = count.kind === 'lines' ? lines : Math.min(lines, Math.abs(piecesOf(draft.items) - count.value));
	}
	return { closes: readingComplete(draft), items: draft.items.length, difference, countGap };
}

/** "Clearly fewer items": half or less of what the built-in reading found (at least 2 of them). */
function clearlyFewer(engine: ReadingQuality, ocr: ReadingQuality): boolean {
	return ocr.items >= 2 && engine.items * 2 <= ocr.items;
}

/**
 * Whether the engine reading may replace the built-in one in the preview without
 * asking: (1) the one that adds up wins; (2) otherwise the smaller difference to the
 * printed total; (3) then the count closer to the printed one. A reading with a
 * bigger difference or clearly fewer items never replaces a better built-in draft
 * (it is only offered to look at).
 */
export function compareReadings(ocr: ParsedReceipt, engine: ParsedReceipt): { better: boolean; ocr: ReadingQuality; engine: ReadingQuality } {
	const a = readingQuality(ocr);
	const b = readingQuality(engine);
	const verdict = (better: boolean) => ({ better, ocr: a, engine: b });
	if (!a.items) return verdict(b.items > 0);
	if (a.closes !== b.closes) return verdict(b.closes);
	if (a.difference !== null && b.difference !== null && b.difference > a.difference + 0.005) return verdict(false);
	if (clearlyFewer(b, a)) return verdict(false);
	// Both add up: the engine's names and details are kept unless it misses the count.
	if (a.closes) return verdict(a.countGap === null || b.countGap === null || b.countGap <= a.countGap);
	if (a.difference !== null && b.difference !== null && b.difference < a.difference - 0.005) return verdict(true);
	if (a.countGap !== null && b.countGap !== null && b.countGap !== a.countGap) return verdict(b.countGap < a.countGap);
	// Nothing to tell them apart by a number: the engine is not worse, it reads names better.
	return verdict(a.difference === null || b.difference === null || Math.abs(a.difference - b.difference) <= 0.005);
}

/** The engine reading replaces the built-in one (see compareReadings). */
export function preferEngine(ocr: ParsedReceipt, engine: ParsedReceipt): boolean {
	return compareReadings(ocr, engine).better;
}

/**
 * The engine's items with row statuses: an amount confirmed by the photo or by
 * quantity x unit price = amount is green, one seen by the engine only is yellow,
 * a line whose own arithmetic fails is yellow with the check marked failed. Each
 * item takes the photo rows of the OCR item with the same amount, for the picture
 * of the row in the preview.
 */
export function reconcileExtraction(extraction: ReceiptExtraction, ocr: ParsedReceipt, lines: ReceiptTextLine[]): ParsedReceipt {
	const seen = ocrAmounts(lines);
	const unused = [...ocr.items];
	// Department headings of the OCR text, for items the engine gave no heading.
	const byText = departmentsByText(extraction.items.map(entry => entry.name), lines);
	const items: ParsedReceiptItem[] = extraction.items.map((entry, index) => {
		let arithmetic: ParsedReceiptItem['arithmetic'] = null;
		if (entry.unitPrice !== null && entry.quantity > 0) {
			arithmetic = Math.abs(roundMoney(entry.quantity * entry.unitPrice) - entry.amount) < 0.015 ? 'ok' : 'failed';
		}
		const onPhoto = seen.has(Math.abs(cents(entry.amount)));
		const twin = unused.findIndex(item => cents(item.grossPrice) === cents(entry.amount));
		const source = twin >= 0 ? unused.splice(twin, 1)[0] : null;
		// A weak OCR pass may miss a row the engine read well: a sure engine amount (Azure's
		// TotalPrice confidence) or a matching quantity x unit price confirms it as well.
		const unsure = entry.confidence !== null && entry.confidence < LOW_CONFIDENCE;
		const confirmed = onPhoto || arithmetic === 'ok' || (entry.confidence !== null && entry.confidence >= HIGH_CONFIDENCE);
		const lowConfidence = arithmetic === 'failed' || unsure || !confirmed;
		// Red only for a contradiction, a low confidence, or an amount nothing vouches for (no confidence given).
		const unconfirmedReason = arithmetic === 'failed' ? 'arithmetic' as const : unsure ? 'low_confidence' as const
			: !confirmed && entry.confidence === null ? 'unseen' as const : null;
		// The engine's heading, else the OCR twin's, else the OCR text's.
		const department = departmentOf(entry.section) ?? (source?.section ? { category: source.section, broad: !!source.sectionBroad } : null) ?? byText[index];
		return {
			...(department ? { section: department.category, ...(department.broad ? { sectionBroad: true } : {}) } : {}),
			name: entry.name,
			quantity: entry.quantity,
			unit: entry.unit,
			unitPrice: entry.unitPrice,
			grossPrice: entry.amount,
			discount: entry.discount,
			price: roundMoney(entry.amount - entry.discount),
			vatCode: entry.vat,
			confidence: entry.confidence,
			lines: source ? [...source.lines] : [],
			lowConfidence,
			code: entry.code,
			arithmetic,
			...(entry.names ? { names: entry.names } : {}),
			...(unconfirmedReason ? { unconfirmed: true, unconfirmedReason } : {})
		};
	});
	// The total the photo confirms wins; otherwise the engine's, then the OCR's.
	const engineTotal = extraction.total;
	const total = engineTotal !== null && (seen.has(Math.abs(cents(engineTotal))) || ocr.total === null) ? engineTotal : ocr.total ?? engineTotal;
	// A reading that closes the printed total (and the printed count, when there is one)
	// vouches for its own rows: an engine without per-field confidence (Gemini,
	// OpenRouter, llama-server) is not marked red for a row an earlier OCR pass missed.
	// Red stays for a missing amount or a quantity x price contradiction only.
	const deposit = ocr.deposit ?? 0;
	const printedCount = ocr.printedCount ?? (extraction.itemCount ? { kind: 'articles' as const, value: extraction.itemCount } : null);
	const itemsSum = roundMoney(items.reduce((sum, item) => sum + item.price, 0));
	const closes = items.length > 0 && total !== null && Math.abs(roundMoney(total - deposit - itemsSum)) <= 0.01
		&& (!printedCount || printedCountFits(printedCount, items));
	if (closes) {
		for (const item of items) {
			if (item.unconfirmedReason !== 'unseen' && item.unconfirmedReason !== 'low_confidence') continue;
			// An amount nothing else vouched for is confirmed by the closed total; a low one stays to check.
			if (item.unconfirmedReason === 'unseen') item.lowConfidence = false;
			delete item.unconfirmed;
			delete item.unconfirmedReason;
		}
	}
	// A date with a time beats the same date without one.
	const purchasedAt = extraction.purchasedAt && !(extraction.purchasedAt.length === 10 && ocr.purchasedAt?.startsWith(extraction.purchasedAt))
		? extraction.purchasedAt : ocr.purchasedAt ?? extraction.purchasedAt;
	return finishReceipt({
		country: ocr.country,
		language: ocr.language,
		currency: extraction.currency ?? ocr.currency,
		// A known chain read by the parser is more reliable than a free-text name.
		storeName: ocr.storeChain ? ocr.storeName : extraction.storeName ?? ocr.storeName,
		storeChain: ocr.storeChain,
		purchasedAt,
		receiptNumber: ocr.receiptNumber ?? extraction.receiptNumber,
		items,
		total,
		deposit,
		strategy: ocr.strategy,
		printedCount
	}, lines);
}
