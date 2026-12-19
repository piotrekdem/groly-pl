// Keywords of receipt lines in the app languages (PL, FR, EN, DE), plus Dutch
// totals seen on Benelux receipts. All patterns run on keyText(): upper case,
// without diacritics ("RÜCKGELD" -> "RUCKGELD", "ZAPŁATY" -> "ZAPLATY").

/** Amount to pay: always the final total. */
export const STRONG_TOTAL = /^(?:.*\s)?(?:DO ZAPLATY|TOTAL TTC|MONTANT TTC|TOTAL A PAYER|NET A PAYER|RESTE A PAYER|MONTANT DU|MONTANT A PAYER|ZU ZAHLEN|AMOUNT DUE|BALANCE DUE|TOTAL DUE|TE BETALEN)\b/;

/** Plain total words; valid only when the line is not a subtotal or a tax summary. */
export const TOTAL = /^(?:SUMA|SUMME|GESAMT(?:SUMME|BETRAG)?|ENDSUMME|TOTAL(?:E)?|TOTAAL|TOT|RAZEM|BETRAG)\b/;

/**
 * Department subtotals, tax summaries and other sums printed among or after the
 * items: skipped, never items and never the receipt total.
 */
export const SUBTOTAL = /^(?:.*\s)?(?:SOUS\s*-?\s*TOTAL|SUB\s*-?\s*TOTAL|ZWISCHENSUMME|TOTAL\s+(?:ALIMENTAIRE|NON ALIMENTAIRE|TVA|HT|ELIGIBLE|VIGN\S*|DES REMISES|REMISES?|ECONOMIES?|AVANTAGES?|SAVINGS?|DISCOUNTS?|BONS?|TAX|VAT|NET|EXCL\S*|POINTS?)|SUMA\s+PTU|TOTAL\s+SAVINGS|YOU SAVED|SIE SPAREN|SIE HABEN|ECONOMIE REALISEE|AANTAL)\b/;

/** Tax summary lines (rates and tax amounts), wherever they are printed. */
export const TAX_LINE = /^(?:SPRZEDAZ\b|PTU\b|TVA\b|T\.V\.A|MWST\b|MW\.?ST|UST\b|STEUER|NETTO|BRUTTO|VAT\b|TAX\b|BTW\b|[A-G]\s*=\s*\d{1,2}[.,]\d)/;

/** Payment, change and item counters: the item list is over. */
export const PAYMENT = /^(?:GOTOWKA|KART[AEY]\b|KARTA PLATNICZA|PLATNOSC|PLATNOSCI|RESZTA|ROZLICZENIE|WPLATA|ESPECES|CB\b|C\.B\.|CARTE BANCAIRE|CARTE\b|PAIEMENT|REGLEMENT|RENDU|A RENDRE|TICKET CLIENT|SCAN COUPON|CHEQUE|BAR\b|BARGELD|BAR GEGEBEN|GEGEBEN|EC[- ]?KARTE|GIROCARD|KARTENZAHLUNG|RUCKGELD|ZURUCK|CASH\b|CARD\b|CARD PAYMENT|CREDIT CARD|DEBIT CARD|CONTACTLESS|TENDERED|CHANGE\b|CHANGE DUE|VISA\b|MASTERCARD|MAESTRO|AMEX|BANCONTACT|BETAALWIJZE|PIN\b|NOMBRE D.?ARTICLES|NOMBRE DE LIGNES|NB\.? ARTICLES|NB\.? LIGNES|AANTAL ARTIKELEN|ANZAHL(?: DER)? ARTIKEL|ANZAHL(?: DER)? POSITIONEN|NUMBER OF ITEMS|ITEMS SOLD|ITEM COUNT|LICZBA (?:POZYCJI|ARTYKULOW)|ILOSC POZYCJI)/;

/** Discount lines: keyword first ("RABAT MASLO -1,00", "2EME A -60%"); the amount is subtracted. */
export const DISCOUNT = /^(?:RABAT|RABATY|OPUST|UPUST|PROMO\S*|PROMOCJA|OBNIZKA|ZNIZKA|REMISE|REMISES|REDUCTION|RABAIS|BON DE REDUCTION|BON REDUCTION|BON IMMEDIAT|COUPON|AVANTAGE|ECONOMIE|[0-9Z]EME A|RABATT|NACHLASS|PREISVORTEIL|PREISNACHLASS|AKTIONSRABATT|DISCOUNT|SAVINGS?|MULTIBUY|OFFER|PRICE CUT|REDUCED)\b|-\s?\d{1,2}\s?%/;
// A mid-line keyword counts only with a negative amount ("CAROTTES PROMO -1,60").

/**
 * Deposit lines (Polish kaucja since 2025, German Pfand, French consigne): money for
 * the bottle or can, not part of the product price. A return ("ZWROT KAUCJI",
 * "LEERGUT", "RETOUR CONSIGNE") is a negative deposit, never a product discount.
 */
export const DEPOSIT = /^(?:ZWROT\s+|RETOUR\s+|RUCKGABE\s+)?(?:KAUCJ\S*|PFAND\S*|LEERGUT\S*|CONSIGNE\S*|DEPOSIT\S*|BOTTLE DEPOSIT|CAN DEPOSIT)\b/;
export const DEPOSIT_RETURN = /\b(?:ZWROT|RETOUR|RUCKGABE|LEERGUT\S*|RETURN|REFUND|REMBOURSEMENT)\b/;

/**
 * Loyalty credits printed among the items ("Ticket E.Leclerc 0,40", "Avantage crédité
 * sur votre carte"): money put on the loyalty card for later, so the price paid today
 * is unchanged. Neither an item nor a discount.
 */
export const LOYALTY_CREDIT = /^(?:DONT\s+)?(?:TICKETS?\s+E\.?\s?LECLERC|CAGNOTT\S*)\b|\bCREDITE(?:S|E|ES)?\b|\bSUR VOTRE CARTE\b|\bA VALOIR\b/;

/** Header of a discount section printed after the total ("BONS DE REDUCTION"). */
export const DISCOUNT_SECTION = /^(?:BONS? DE REDUCTION|REMISES? IMMEDIATES?|VOS REMISES|VOS AVANTAGES|RABATTE|IHRE RABATTE|DISCOUNTS|YOUR SAVINGS|SAVINGS|RABATY|UPUSTY|PROMOCJE|OSZCZEDNOSCI)\b/;

/**
 * Lines that are never items: section headers ">> FRAIS", separators, loyalty and
 * points programmes, app banners and adverts, payment terminal and fiscal unit
 * (TSE) records, greetings and contact details.
 */
export const NOT_AN_ITEM = [
	/^(?:>>|<<|»|\*{2,}|={3,}|-{3,}|_{3,}|#{2,}|\+{3,})/,
	// "dont recyclage 2,17", "dont éco-participation 0,50": part of the price above, not an item.
	/^(?:DONT|INCL\.?|INKL\.?|W TYM)\s+(?!.*(?:CONSIGNE|KAUCJ|PFAND))/,
	/\b(?:FIDELITE|CARTE FIDELITE|SOLDE|CAGNOTTE|VIGNETTE\S*|VIGN\b|POINTS?|PUNKT(?:Y|OW|E)?|PAYBACK|CLUBCARD|NECTAR|DEUTSCHLANDCARD|LIDL PLUS|SAMMELN|BONUS|LOYALTY|REWARDS?|MEMBER)\b/,
	/\b(?:APP|APLIKACJ\S*|APPLICATION|TELECHARGEZ|DOWNLOAD|SCANNEN|SCAN THE|WWW|HTTPS?)\b/,
	/\b(?:TSE|SIGNATUR|SERIENNUMMER|TRANSAKTIONSNUMMER|TERMINAL|TERMINAL-?ID|TID|AID|AUTOR\S*|AUTORISATION|AUTHORI[SZ]ATION|APPROVED|ACCEPTED|GENEHMIGT|ZAHLUNG ERFOLGT|SANS CONTACT|CONTACTLESS|MERCHANT|COMMERCANT|DEBIT\b|TRANSACTION|TRANSAKCJ\S*|TRANS\b|TRANS-?NO|BELEG|BON-?NR|KASSE\b|KASSIERER|CAISSE\b|CAISSIER|OPERATEUR|HOTESSE|KASJER|KASA\b|NR SYS|TPV\b|DUPLICATA|COPY|KOPIA|KUNDENBELEG|HANDLERBELEG)\b/,
	/\b(?:MERCI|DANKE|THANK|THANKS|DZIEKUJEMY|ZAPRASZAMY|WILLKOMMEN|BIENVENUE|WELCOME|BONNE JOURNEE|AU REVOIR|BRAVO|VOUS AVEZ|SEE YOU|AUF WIEDERSEHEN|OPENINGSTIJDEN|HORAIRES|OFFNUNGSZEITEN|GODZINY)\b/,
	/\b(?:TEL|TEL\.|TELEPHONE|TELEFON|PHONE|FAX|NIP|REGON|BDO|KRS|SIRET|SIREN|RCS|NAF|APE|USTID|UST-?ID\S*|UST-?IDNR|STEUERNUMMER|STEUER-?NR|ST\.?-?NR|VAT NO|VAT REG\S*|COMPANY NO|BTW-?NR|IBAN|BIC)\b/
];

/** Receipt or transaction number printed in the header or footer. */
export const RECEIPT_NUMBER: RegExp[] = [
	/\b(?:TRANS(?:ACTION)?\s*-?\s*(?:NO|NR|N°|#)|TRANSAKTIONS?-?NR|TRANSACTION NUMBER)\s*[.:#]?\s*([A-Z0-9][A-Z0-9 /-]{0,24})/,
	/\b(?:BELEG|BON)\s*-?\s*(?:NR|NUMMER)\s*[.:#]?\s*([A-Z0-9][A-Z0-9/-]{0,24})/,
	/\bRECEIPT\s*(?:NO|NUMBER|NR|#)\s*[.:#]?\s*([A-Z0-9][A-Z0-9/-]{0,24})/,
	/\bRECEIPT\s*#\s*([A-Z0-9][A-Z0-9/-]{0,24})/,
	// "Ticket 0325 Caisse 002 le 05/12/2026": the number alone, never the date after it.
	/\bTICKET\s*(?:N°|NO|NR|NUMERO|#)?\s*[.:#]?\s*(\d{1,12})(?![\d/.,:])/,
	/\b(?:NR|NUMER)\s*(?:PARAGONU|WYDR(?:UKU)?|SYS(?:TEMOWY)?|TRANSAKCJI)\s*[.:#]?\s*([A-Z0-9][A-Z0-9/-]{0,24})/,
	/\bPARAGON\s*(?:NR|#)\s*[.:#]?\s*([A-Z0-9][A-Z0-9/-]{0,24})/,
	// Intermarché footer "01234 C002 06025 T0325": store, register, operator, ticket.
	/\bC\d{2,4}\s+\d{3,6}\s+T(\d{3,6})\b/
];

/** Lines whose date is not the purchase date (offer validity, best-before). */
export const NOT_PURCHASE_DATE = /\b(?:VALABLE|JUSQU|VALID|EXPIR|GULTIG|GILT BIS|BIS ZUM|WAZN|DO DNIA|NAJLEPIEJ|DLC|DDM|MHD|BEST BEFORE|USE BY|OFFRE|ANGEBOT|PROMOCJA DO)/;

/** Words of a receipt header next to the purchase date. */
export const PURCHASE_DATE_HINT = /\b(?:TICKET|CAISSE|DATE|DATA|DATUM|KASA|BELEG|BON|HEURE|GODZ|UHRZEIT|TIME|LE)\b/;

export const LANGUAGE_MARKERS: Record<'pl' | 'fr' | 'en' | 'de', RegExp[]> = {
	pl: [/PARAGON\s*FISKALNY/, /\bNIP\b/, /\bPTU\b/, /\bSUMA\b/, /\bDO ZAPLATY\b/, /SPRZEDAZ/, /\bGOTOWKA\b/, /\bRESZTA\b/, /\bRABAT\b/, /\bKASJER\b/, /\bZL\b/, /\bPLN\b/],
	fr: [/\bTVA\b/, /\bSIRET\b/, /\bA PAYER\b/, /\bMONTANT\b/, /\bESPECES\b/, /\bA RENDRE\b/, /\bMERCI\b/, /\bTICKET\b/, /\bCB\b/, /\bREMISE\b/, /\bCAISSE\b/, /\bARTICLES?\b/, /\bSOUS-?TOTAL\b/],
	de: [/\bMWST\b/, /\bUST\b/, /\bSUMME\b/, /\bZU ZAHLEN\b/, /\bGESAMT/, /\bRUCKGELD\b/, /\bGEGEBEN\b/, /\bEC-?KARTE\b/, /\bKARTENZAHLUNG\b/, /\bTSE\b/, /\bBELEG/, /\bPFAND\b/, /\bRABATT\b/, /\bSTEUER/],
	en: [/\bSUBTOTAL\b/, /\bVAT\b/, /\bAMOUNT DUE\b/, /\bBALANCE DUE\b/, /\bCHANGE\b/, /\bCASH\b/, /\bTHANK YOU\b/, /\bRECEIPT\b/, /\bDISCOUNT\b/, /\bSAVINGS?\b/, /\bTAX\b/, /\bCARD PAYMENT\b/, /\bITEMS?\b/]
};

/** Strong country hints: tax ids and fiscal titles (their digits are never checked). */
export const COUNTRY_HINTS: Array<[string, RegExp]> = [
	['PL', /PARAGON\s*FISKALNY|\bNIP\b|\bREGON\b|\bBDO\b/],
	['BE', /\b(?:TVA|BTW|IVA)\s*[:.]?\s*BE\b|\bBE\s?0\d{3}/],
	['NL', /\bBTW\s*[:.]?\s*NL\b|\bKASSABON\b/],
	['FR', /\bSIRET\b|\bSIREN\b|\bRCS\b|\bNAF\b|\bTVA\s*[:.]?\s*FR\b/],
	['AT', /\bATU\d{8}\b/],
	['DE', /\bUST-?ID\S*|\bSTEUERNUMMER\b|\bSTEUER-?NR\b|\bST\.?-?NR\b|\bDE\s?\d{9}\b|\bTSE\b/],
	['GB', /\bVAT\s*(?:NO|REG\S*|NUMBER)\b|\bGB\s?\d{9}\b/]
];

/** Weak hints: words of the keyword language, used when no tax id is readable. */
export const LANGUAGE_COUNTRY: Record<'pl' | 'fr' | 'en' | 'de', string> = { pl: 'PL', fr: 'FR', en: 'GB', de: 'DE' };
export const DUTCH_MARKERS: RegExp[] = [/\bTOTAAL\b/, /\bBTW\b/, /\bBETAALWIJZE\b/, /\bARTIKELEN\b/, /\bKASSABON\b/, /\bTE BETALEN\b/];

/**
 * Item count printed on the receipt ("Total 20 articles", "Nombre de lignes: 22",
 * "Anzahl Artikel 7", "Liczba pozycji: 5", "Number of items 3"), on keyText().
 * Group 1 is the number; `kind` tells lines from articles.
 */
export const PRINTED_COUNT: Array<{ kind: 'lines' | 'articles'; pattern: RegExp }> = [
	{ kind: 'lines', pattern: /\b(?:NOMBRE DE LIGNES|NB\.? ?LIGNES|ANZAHL(?: DER)? POSITIONEN|LICZBA POZYCJI|ILOSC POZYCJI|NUMBER OF LINES|AANTAL REGELS)\s*[:.=]?\s*(\d{1,3})(?!\d|[.,]\d)/ },
	{ kind: 'articles', pattern: /\b(?:NOMBRE D.?ARTICLES|NB\.? ?ARTICLES|ANZAHL(?: DER)? ARTIKEL|LICZBA ARTYKULOW|NUMBER OF ITEMS|ITEMS? SOLD|ITEM COUNT|AANTAL ARTIKELEN)\s*[:.=]?\s*(\d{1,3})(?!\d|[.,]\d)/ },
	{ kind: 'articles', pattern: /^(?:TOTAL|SUMME|SUMA|TOTAAL)?\s*(\d{1,3})\s+(?:ARTICLES?|ARTIKEL|ARTIKELEN|ITEMS?|POZYCJ[EI]|ARTYKUL(?:OW|Y))\b/ }
];

/**
 * Month names and their usual abbreviations in the app languages, on keyText()
 * (no diacritics): French, Polish (nominative and genitive), German and English.
 */
export const MONTH_NAMES: string[][] = [
	['JANVIER', 'JANV', 'STYCZEN', 'STYCZNIA', 'STY', 'JANUAR', 'JANNER', 'JANUARY', 'JAN'],
	['FEVRIER', 'FEVR', 'FEV', 'LUTY', 'LUTEGO', 'LUT', 'FEBRUAR', 'FEBRUARY', 'FEB'],
	['MARS', 'MARZEC', 'MARCA', 'MARZ', 'MARCH', 'MAR'],
	['AVRIL', 'AVR', 'KWIECIEN', 'KWIETNIA', 'KWI', 'APRIL', 'APR'],
	['MAI', 'MAJ', 'MAJA', 'MAY'],
	['JUIN', 'CZERWIEC', 'CZERWCA', 'CZE', 'JUNI', 'JUNE', 'JUN'],
	['JUILLET', 'JUIL', 'LIPIEC', 'LIPCA', 'LIP', 'JULI', 'JULY', 'JUL'],
	['AOUT', 'SIERPIEN', 'SIERPNIA', 'SIE', 'AUGUST', 'AUG'],
	['SEPTEMBRE', 'SEPT', 'WRZESIEN', 'WRZESNIA', 'WRZ', 'SEPTEMBER', 'SEP'],
	['OCTOBRE', 'OCT', 'PAZDZIERNIK', 'PAZDZIERNIKA', 'PAZ', 'OKTOBER', 'OKT', 'OCTOBER'],
	['NOVEMBRE', 'NOV', 'LISTOPAD', 'LISTOPADA', 'LIS', 'NOVEMBER'],
	['DECEMBRE', 'DEC', 'GRUDZIEN', 'GRUDNIA', 'GRU', 'DEZEMBER', 'DEZ', 'DECEMBER']
];

/**
 * Column titles of table receipts in the app languages, on keyText(): quantity,
 * description, unit price, amount and VAT ("Q DESIGNATION P.U. MONT. TVA",
 * "QTE DESCRIPTION PRIX MONTANT", "Menge Bezeichnung Preis Betrag", "Ilość Nazwa Cena Wartość").
 */
export const TABLE_HEADER_WORD = /(?<![\p{L}])(?:QTE|QTY|QTE\.|QUANTITE|QUANTITY|MENGE|ILOSC|DESIGNATION|DESCRIPTION|LIBELLE|ARTICLE|BEZEICHNUNG|ARTIKEL|NAZWA|TOWAR|PRIX|P\.\s?U\.?|PU|PREIS|CENA|PRICE|MONTANT|MONT\.?|BETRAG|WARTOSC|AMOUNT|TVA|MWST|PTU|VAT)(?![\p{L}])/u;
