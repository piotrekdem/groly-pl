// Department headings printed on receipts (">> BOUCHERIE TRAD.", ">> LEGUMES",
// "NABIAŁ", "OBST & GEMÜSE") in PL, FR, EN and DE. A heading is never an item: it
// gives the items under it, up to the next heading, a category of the app
// (src/lib/categories.ts). A broad one (">> EPICERIE") is only a hint that the
// product's own rules always beat.
import { keyText, type ParsedReceiptItem, type ReceiptTextLine } from './common';

export type Department = { category: string; broad: boolean };

type Word = { category: string; broad?: boolean; /** Also a heading on its own line, without ">>". */ alone?: boolean };

const words = (category: string, list: string, options: Omit<Word, 'category'> = {}): Array<[string, Word]> =>
	list.split(' ').map(word => [word, { category, ...options }]);

/** Department words, as keyText writes them (upper case, no diacritics, Ł → L). */
const DEPARTMENT_WORDS = new Map<string, Word>([
	...words('obst', 'LEGUMES FRUITS PRIMEUR PRIMEURS WARZYWA OWOCE PRODUCE VEGETABLES OBST GEMUSE GEMUESE', { alone: true }),
	...words('obst', 'LEGUME FRUIT VEG'),
	...words('fleisch', 'BOUCHERIE VOLAILLES CHARCUTERIE POISSONNERIE MAREE MIESO WEDLINY BUTCHER BUTCHERY FLEISCH METZGEREI WURSTWAREN', { alone: true }),
	...words('fleisch', 'MEAT', { alone: true }),
	...words('fleisch', 'VOLAILLE POISSON RYBY FISH WURST FISCH'),
	...words('milch', 'CREMERIE LAITIERS NABIAL DAIRY MOLKEREI MOLKEREIPRODUKTE MILCHPRODUKTE', { alone: true }),
	...words('milch', 'LAITIER FROMAGES FROMAGE SERY CHEESE KASE KAESE'),
	...words('milch', 'FRAIS', { broad: true }),
	...words('backwaren', 'BOULANGERIE PATISSERIE VIENNOISERIE PIECZYWO BAKERY BACKWAREN BACKEREI BAECKEREI', { alone: true }),
	...words('haushalt', 'VAISSELLE VAISSELLES PEM BAZAR DROGUERIE ENTRETIEN MENAGE ELECTROMENAGER CHEMIA HOUSEHOLD CLEANING HAUSHALT HAUSHALTSWAREN', { alone: true }),
	...words('koerperpflege', 'HYGIENE PARFUMERIE BEAUTE DROGERIE DROGERIA KOSMETYKI HIGIENA TOILETRIES KOSMETIK', { alone: true }),
	...words('koerperpflege', 'BEAUTY'),
	...words('getraenke', 'BOISSONS LIQUIDES NAPOJE ALKOHOLE DRINKS BEVERAGES GETRANKE GETRAENKE', { alone: true }),
	...words('getraenke', 'CAVE VINS'),
	...words('tiefkuehl', 'SURGELES MROZONKI FROZEN TIEFKUHL TIEFKUEHL TIEFKUHLKOST TIEFKUEHLKOST', { alone: true }),
	...words('snacks', 'CONFISERIE BISCUITERIE SLODYCZE CONFECTIONERY SUSSWAREN SUESSWAREN', { alone: true }),
	...words('snacks', 'SWEETS SNACKS'),
	...words('konserven', 'CONSERVES KONSERWY', { alone: true }),
	...words('gewuerze', 'EPICERIE ALIMENTATION SPOZYWCZE GROCERY GROCERIES LEBENSMITTEL', { broad: true, alone: true })
]);

/** Words a heading may carry besides its departments ("FRUITS ET LEGUMES", "BOUCHERIE TRAD."). */
const FILLER = new Set(['ET', 'I', 'AND', 'UND', '&', '+', '/', '-', 'DE', 'DES', 'DU', 'LA', 'LE', 'LES', 'PRODUITS', 'PRODUIT', 'RAYON', 'TRAD', 'TRADITIONNELLE', 'TRADITION',
	'ARTYKULY', 'DZIAL', 'GOSPODARCZA', 'FRESH', 'FRISCH', 'FRISCHE', 'SECTION', 'DEPT', 'DEPARTMENT', 'ABTEILUNG', 'LIBRE', 'SERVICE', 'ULTRA', 'SALEE', 'SUCREE', 'SEC']);

const MARK = /^(?:>>|»|\*{2,}|#{2,})\s*/u;
const tokensOf = (text: string) => keyText(text).replace(/[.:;,]+/gu, ' ').split(/\s+/u).filter(Boolean);

/** The department a heading text names (">>" optional); null when no word is known. */
export function departmentOf(text: string | null | undefined): Department | null {
	if (!text) return null;
	const found = tokensOf(text.replace(MARK, '')).map(token => DEPARTMENT_WORDS.get(token)).filter((word): word is Word => !!word);
	if (!found.length) return null;
	// The first specific department wins over a broad one ("EPICERIE FINE BOUCHERIE" stays specific).
	const word = found.find(entry => !entry.broad) ?? found[0];
	return { category: word.category, broad: !!word.broad };
}

/**
 * A heading line: one marked ">>" (any department, known or not, ends the previous
 * section), or a line that is only department words, without a digit ("NABIAŁ",
 * "FRUITS ET LEGUMES", "OBST & GEMÜSE"). Null for any other line.
 */
export function sectionHeading(text: string): { department: Department | null } | null {
	const trimmed = text.trim();
	if (MARK.test(trimmed)) {
		const rest = trimmed.replace(MARK, '');
		return rest && /\p{L}/u.test(rest) ? { department: departmentOf(rest) } : null;
	}
	if (/\d/u.test(trimmed) || !/\p{L}{2}/u.test(trimmed)) return null;
	const tokens = tokensOf(trimmed);
	if (!tokens.length || tokens.length > 5) return null;
	let departments = 0;
	for (const token of tokens) {
		const word = DEPARTMENT_WORDS.get(token);
		if (word) { if (!word.alone && tokens.length === 1) return null; departments++; continue; }
		if (!FILLER.has(token)) return null;
	}
	return departments ? { department: departmentOf(trimmed) } : null;
}

/** A standalone heading written as ">> " so no reading takes it for an item name. */
export function markHeadings<T extends ReceiptTextLine>(lines: T[]): T[] {
	return lines.map(line => !MARK.test(line.text.trim()) && sectionHeading(line.text) ? { ...line, text: `>> ${line.text.trim()}` } : line);
}

/** The heading in force on every line (the last one above it), as printed; null on the heading itself. */
export function headingsByLine(lines: Array<Pick<ReceiptTextLine, 'text'>>): Array<string | null> {
	let current: string | null = null;
	return lines.map(line => {
		const heading = sectionHeading(line.text);
		if (heading) current = heading.department ? line.text.trim() : null;
		return heading ? null : current;
	});
}

/** The department in force on every line (the last heading above it). */
export function departmentsByLine(lines: Array<Pick<ReceiptTextLine, 'text'>>): Array<Department | null> {
	return headingsByLine(lines).map(departmentOf);
}

/** Sets `section` on items read with their line numbers. */
export function assignSectionsByLine(items: ParsedReceiptItem[], lines: Array<Pick<ReceiptTextLine, 'text'>>): void {
	const departments = departmentsByLine(lines);
	if (!departments.some(Boolean)) return;
	for (const item of items) {
		const department = item.lines.length ? departments[Math.min(...item.lines)] : null;
		setSection(item, department ?? null);
	}
}

const nameKey = (text: string) => tokensOf(text).filter(token => /\p{L}{3,}/u.test(token)).slice(0, 2).join(' ');

/**
 * The department of each item name found in the text, in reading order (engines
 * without line numbers: Azure's content, the OCR text an AI reading is checked
 * against). A name not found keeps no department.
 */
export function departmentsByText(names: string[], lines: Array<Pick<ReceiptTextLine, 'text'>>): Array<Department | null> {
	return headingsByText(names, lines).map(departmentOf);
}

/** Like departmentsByText, the heading text as printed (for an engine's own field). */
export function headingsByText(names: string[], lines: Array<Pick<ReceiptTextLine, 'text'>>): Array<string | null> {
	const departments = headingsByLine(lines);
	if (!departments.some(Boolean)) return names.map(() => null);
	const keys = lines.map(line => keyText(line.text));
	let cursor = 0;
	return names.map(name => {
		const key = nameKey(name);
		if (!key) return null;
		const at = keys.findIndex((text, index) => index >= cursor && text.includes(key));
		const found = at >= 0 ? at : keys.findIndex(text => text.includes(key));
		if (found < 0) return null;
		if (at >= 0) cursor = at + 1;
		return departments[found];
	});
}

export function setSection(item: Pick<ParsedReceiptItem, 'section' | 'sectionBroad'>, department: Department | null): void {
	if (!department) return;
	item.section = department.category;
	if (department.broad) item.sectionBroad = true;
}
