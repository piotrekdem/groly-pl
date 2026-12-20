// The draft a scan answers with: the parsed receipt plus, per item, the barcode,
// the product it matches, the rows on the photo and a name suggestion. Shared by
// the scan endpoint and the engine jobs, so a better reading looks the same.
import type { ParsedReceipt, ReceiptWord } from '#lib/receipts/index';
import { extractBarcode, matchReceiptItems, receiptNameDictionary } from '#lib/server/receiptMatching';
import { suggestName } from '#lib/receipts/nameDictionary';
import { receiptIdentifiers } from '#lib/receipts/qr';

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
		const { name, barcode } = extractBarcode(item.name, receiptIds);
		// An EAN printed on its own line of a table receipt ("3410532200668 479,90").
		const coded = barcode ?? (item.code ? extractBarcode(item.code, receiptIds).barcode : null);
		return { ...item, name, barcode: coded };
	});
	const matches = matchReceiptItems(tx, userId, items);
	// A name to check (photo read with doubt) gets the nearest name the user already knows, as a suggestion.
	const doubtful = photo && items.some(item => item.lowConfidence);
	const dictionary = doubtful ? receiptNameDictionary(tx, userId, draft.storeName) : [];
	return {
		...draft, items: items.map((item, index) => ({
			...item, match: matches[index],
			...(photo ? { box: itemBox(lines, item.lines) } : {}),
			...(item.lowConfidence && dictionary.length ? { suggestion: suggestName(item.name, dictionary) } : {})
		}))
	};
}
