// The draft a scan answers with: the parsed receipt plus, per item, the barcode,
// the product it matches, the rows on the photo and a name suggestion. Shared by
// the scan endpoint and the engine jobs, so a better reading looks the same.
import type { ParsedReceipt, ReceiptWord } from '#lib/receipts/index';
import { extractBarcode, matchReceiptItemsWithNames, receiptNameDictionary } from '#lib/server/receiptMatching';
import { inferReceiptLanguage } from '#lib/receipts/receiptLanguage';
import { suggestName } from '#lib/receipts/nameDictionary';
import { receiptIdentifiers } from '#lib/receipts/qr';
import { isStoreItemCode, splitStoreItemCode } from '#lib/receipts/storeItemCode';

type Tx = any;
export type ScanLine = { text: string; confidence: number | null; height?: number | null; words?: ReceiptWord[] };

/** Rows of an item on the photo (pixels): from the top of its highest word to the bottom of its lowest. */
export function itemBox(lines: ScanLine[], indexes: number[]): { top: number; height: number } | null {
	const words = indexes.flatMap(index => lines[index]?.words ?? []);
	if (!words.length) return null;
	const top = Math.min(...words.map(word => word.top));
	const bottom = Math.max(...words.map(word => word.top + word.height));
	return { top, height: bottom - top };
}

export function scanDraft(tx: Tx, userId: string, draft: ParsedReceipt, lines: ScanLine[], photo: boolean) {
	// Transaction, register and terminal numbers identify the receipt, not a product.
	// The receipt number is a hint against saving it twice, never a product EAN.
	const receiptIds = receiptIdentifiers(lines);
	const receiptDigits = draft.receiptNumber?.replace(/\D/gu, '');
	if (receiptDigits && receiptDigits.length >= 8) receiptIds.add(receiptDigits);
	const items = draft.items.map(item => {
		const read = extractBarcode(item.name, receiptIds);
		// A shop article code before the name ("MO88953 PAPIER PEINT"), from any engine,
		// is cut from the name shown and kept apart; so is a code field that is no EAN.
		const split = splitStoreItemCode(read.name);
		// An EAN printed on its own line of a table receipt ("3410532200668 479,90").
		const coded = read.barcode ?? (item.code ? extractBarcode(item.code, receiptIds).barcode : null);
		const fieldCode = !coded && item.code && isStoreItemCode(item.code.trim().toUpperCase()) ? item.code.trim().toUpperCase() : null;
		const storeItemCode = item.storeItemCode ?? split.storeItemCode ?? fieldCode;
		return { ...item, name: split.name, barcode: coded, storeItemCode };
	});
	// No language read from the receipt (an AI reading, a QR link, an unreadable
	// header): it is inferred, so the dictionary step knows its read names too.
	const language = inferReceiptLanguage({
		language: draft.language, country: draft.country, storeName: draft.storeName, currency: draft.currency,
		lines, itemNames: items.map(item => item.name)
	});
	const matched = matchReceiptItemsWithNames(tx, userId, items, draft.storeName, language);
	// A name to check (photo read with doubt) gets the nearest name the user already knows, as a suggestion.
	const doubtful = photo && items.some(item => item.lowConfidence);
	const dictionary = doubtful ? receiptNameDictionary(tx, userId, draft.storeName) : [];
	return {
		...draft, language, items: items.map((item, index) => ({
			...item, match: matched[index].match,
			// A new product gets the dictionary's names, unless the engine gave its own.
			...(!matched[index].match && matched[index].generic && !(item.names && Object.keys(item.names).length) ? { names: matched[index].generic } : {}),
			...(photo ? { box: itemBox(lines, item.lines) } : {}),
			...(item.lowConfidence && dictionary.length ? { suggestion: suggestName(item.name, dictionary) } : {})
		}))
	};
}
