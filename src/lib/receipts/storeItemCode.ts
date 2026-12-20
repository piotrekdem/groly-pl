// A shop's own article code (SKU) printed before the product name on table receipts
// ("MO88953 PAPIER PEINT", "BV19450081 VIS INOX"). It is not a global EAN: it is kept
// in its own field, cut from the name shown, and remembered per store.

/** 5–14 capitals and digits, at least 4 of them digits. */
const CODE = /^(?=(?:\D*\d){4})[A-Z0-9]{5,14}$/u;
/** Sizes and packs that look like codes: 4X125G, 500ML, 1500G, 2X1L. */
const SIZE = /^(?:\d+X)?\d+(?:[.,]\d+)?(?:G|GR|KG|MG|ML|CL|DL|L|M|CM|MM|W|V|PCS|SZT)$/u;
/** A pure-digit EAN (8, 12, 13 or 14 digits) is a barcode, handled apart. */
const EAN = /^(?:\d{8}|\d{12,14})$/u;

export function isStoreItemCode(token: string): boolean {
	return CODE.test(token) && !SIZE.test(token) && !EAN.test(token);
}

/**
 * The leading article code of a receipt line and the name without it, or the name
 * unchanged with no code. The rest must still read as a name (a letter in it).
 */
export function splitStoreItemCode(name: string): { name: string; storeItemCode: string | null } {
	const match = name.trim().match(/^(\S+)\s+(.*\p{L}.*)$/u);
	if (!match) return { name, storeItemCode: null };
	const token = match[1].replace(/[:;,.-]+$/u, '');
	if (!isStoreItemCode(token)) return { name, storeItemCode: null };
	return { name: match[2].trim(), storeItemCode: token };
}

/** Key that groups spellings of one store: case, accents, spaces and punctuation ignored. */
export function storeItemStoreKey(name: string | null | undefined): string {
	return (name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]+/gu, '');
}
