// Store chains recognised on receipts (Poland, France, Germany, UK, Benelux), with the country each
// one points to (null: present in both countries). Matching is done on the
// header and on legal entity names printed by the cash register.
import { keyText, type ReceiptCountry, type ReceiptTextLine } from './common';

type Chain = { name: string; country: ReceiptCountry | null; patterns: RegExp[] };

export const STORE_CHAINS: Chain[] = [
	{ name: 'Biedronka', country: 'PL', patterns: [/\bBIEDRONKA\b/, /JERONI\p{L}*\s*MARTINS/u] },
	{ name: 'Żabka', country: 'PL', patterns: [/\bZABKA\b/] },
	{ name: 'Dino', country: 'PL', patterns: [/\bDINO POLSKA\b/, /^DINO\b/] },
	{ name: 'Netto', country: null, patterns: [/\bNETTO\b/] },
	{ name: 'Stokrotka', country: 'PL', patterns: [/\bSTOKROTKA\b/] },
	{ name: 'Rossmann', country: 'PL', patterns: [/\bROSSMANN\b/] },
	{ name: 'Lidl', country: null, patterns: [/\bLIDL\b/] },
	{ name: 'Kaufland', country: null, patterns: [/\bKAUFLAND\b/] },
	{ name: 'Auchan', country: null, patterns: [/\bAUCHAN\b/] },
	{ name: 'Carrefour', country: null, patterns: [/\bCARREFOUR\b/] },
	{ name: 'Aldi', country: null, patterns: [/\bALDI\b/] },
	{ name: 'E.Leclerc', country: 'FR', patterns: [/\bE\.?\s?LECLERC\b/, /\bLECLERC\b/] },
	{ name: 'Intermarché', country: 'FR', patterns: [/\bINTERMARCHE\b/, /\bITM\b/] },
	{ name: 'Monoprix', country: 'FR', patterns: [/\bMONOPRIX\b/] },
	{ name: 'Franprix', country: 'FR', patterns: [/\bFRANPRIX\b/] },
	{ name: 'Casino', country: 'FR', patterns: [/\bGEANT CASINO\b/, /\bCASINO\b/] },
	{ name: 'Super U', country: 'FR', patterns: [/\bSUPER U\b/, /\bHYPER U\b/, /\bU EXPRESS\b/, /\bSYSTEME U\b/] },
	{ name: 'Picard', country: 'FR', patterns: [/\bPICARD\b/] },
	{ name: 'REWE', country: 'DE', patterns: [/\bREWE\b/] },
	{ name: 'EDEKA', country: 'DE', patterns: [/\bEDEKA\b/] },
	{ name: 'Penny', country: null, patterns: [/\bPENNY\b/] },
	{ name: 'dm', country: null, patterns: [/\bDM-?DROGERIE\b/] },
	{ name: 'Tesco', country: 'GB', patterns: [/\bTESCO\b/] },
	{ name: "Sainsbury's", country: 'GB', patterns: [/\bSAINSBURY/] },
	{ name: 'Asda', country: 'GB', patterns: [/\bASDA\b/] },
	{ name: 'Morrisons', country: 'GB', patterns: [/\bMORRISONS\b/] },
	{ name: 'Waitrose', country: 'GB', patterns: [/\bWAITROSE\b/] },
	{ name: 'Albert Heijn', country: 'NL', patterns: [/\bALBERT HEIJN\b/] },
	{ name: 'Jumbo', country: 'NL', patterns: [/\bJUMBO\b/] },
	{ name: 'Delhaize', country: 'BE', patterns: [/\bDELHAIZE\b/] },
	{ name: 'Colruyt', country: 'BE', patterns: [/\bCOLRUYT\b/] },
	{ name: 'Action', country: null, patterns: [/^\W*ACTION\W*$/] },
	{ name: 'Spar', country: null, patterns: [/\bSPAR\b/] }
];

/** First known chain in the header (first 12 lines), then anywhere on the receipt. */
export function findStoreChain(lines: ReceiptTextLine[]): Chain | null {
	const search = (subset: ReceiptTextLine[]) => {
		for (const line of subset) {
			const text = keyText(line.text);
			const chain = STORE_CHAINS.find(candidate => candidate.patterns.some(pattern => pattern.test(text)));
			if (chain) return chain;
		}
		return null;
	};
	return search(lines.slice(0, 12)) ?? search(lines.slice(12));
}

// Header lines that are not a store name: tax ids, addresses, phone numbers, receipt titles.
const NOT_A_NAME = /\b(?:NIP|SIRET|SIREN|TVA|TEL|PARAGON|FISKALNY|TICKET|FACTURE|UL|AL|RUE|AVENUE|BD|PLACE|ROUTE|SP Z O ?O|S\.?A\.?|SAS|SARL|GMBH|KG|STR|STRASSE|PLATZ|UST|STEUER|ROAD|STREET|LANE|VAT|LTD|PLC|RECEIPT|KASSENBON|BELEG|WELCOME|BIENVENUE|WILLKOMMEN)\b|\d{2}-\d{3}|\d{4,5}/;

/** The chain name when known, otherwise the first header line that looks like a name. */
export function findStoreName(lines: ReceiptTextLine[], chain: Chain | null): string | null {
	if (chain) return chain.name;
	for (const line of lines.slice(0, 6)) {
		const text = line.text.trim();
		// Logos and stains read with low confidence are not a name.
		if ((line.confidence ?? 100) < 60) continue;
		if (text.length < 3 || !/\p{L}{3}/u.test(text) || NOT_A_NAME.test(keyText(text)) || /\d[.,]\d{2}(?!\d)/u.test(text)) continue;
		return text.slice(0, 100);
	}
	return null;
}
