import { describe, expect, it } from 'vitest';
import { parseReceiptText } from './index';
import { departmentOf, departmentsByText, sectionHeading } from './sections';

const line = (text: string) => ({ text, confidence: 95 });
const category = (text: string) => {
	const heading = sectionHeading(text);
	return heading ? heading.department?.category ?? null : undefined;
};

describe('department headings printed on receipts', () => {
	it('recognizes the >> headings of a French receipt and maps them to the app categories', () => {
		expect(category('>> BOUCHERIE TRAD.')).toBe('fleisch');
		expect(category('>> EPICERIE')).toBe('gewuerze');
		expect(sectionHeading('>> EPICERIE')!.department!.broad).toBe(true);
		expect(category('>> VAISSELLES')).toBe('haushalt');
		expect(category('>> PEM')).toBe('haushalt');
		expect(category('>> LEGUMES')).toBe('obst');
		expect(category('>> BOULANGERIE')).toBe('backwaren');
		expect(category('PRODUITS LAITIERS')).toBe('milch');
		expect(category('FRUITS ET LEGUMES')).toBe('obst');
		// An unknown >> heading is still a heading: it ends the section above.
		expect(category('>> DIVERS')).toBeNull();
	});

	it('recognizes standalone Polish, English and German headings without a price', () => {
		expect(['NABIAŁ', 'PIECZYWO', 'WARZYWA', 'OWOCE', 'MIĘSO', 'CHEMIA'].map(category)).toEqual(['milch', 'backwaren', 'obst', 'obst', 'fleisch', 'haushalt']);
		expect(['PRODUCE', 'BAKERY', 'DAIRY', 'MEAT', 'HOUSEHOLD'].map(category)).toEqual(['obst', 'backwaren', 'milch', 'fleisch', 'haushalt']);
		expect(['OBST & GEMÜSE', 'FLEISCH', 'BACKWAREN', 'DROGERIE'].map(category)).toEqual(['obst', 'fleisch', 'backwaren', 'koerperpflege']);
	});

	it('never takes a product line with a price, or an ordinary product name, for a heading', () => {
		expect(sectionHeading('WARZYWA 3,99')).toBeNull();
		expect(sectionHeading('LEGUMES SURGELES 2.50')).toBeNull();
		expect(sectionHeading('MLEKO 3,2%')).toBeNull();
		expect(sectionHeading('OREO')).toBeNull();
		expect(sectionHeading('TOTAL A PAYER')).toBeNull();
		expect(departmentOf('BOUCHERIE TRAD.')).toEqual({ category: 'fleisch', broad: false });
		expect(departmentOf(null)).toBeNull();
	});

	it('does not turn headings into items and gives their category to the items below', () => {
		const receipt = parseReceiptText(['E.LECLERC', '>> BOUCHERIE TRAD.', 'MERGUEZ TRAD 9,09', '>> EPICERIE', 'OREO 2,10', 'RIZ BASMATI 1,99',
			'>> VAISSELLES', 'ASSIETTE 3,50', '>> PEM', 'EPONGE 1,20', '>> LEGUMES', 'CAROTTES 1,10', 'TOTAL 18,98'].map(line), { country: 'FR', ocr: true });
		expect(receipt.items.map(item => [item.name, item.section, item.sectionBroad ?? false])).toEqual([
			['MERGUEZ TRAD', 'fleisch', false], ['OREO', 'gewuerze', true], ['RIZ BASMATI', 'gewuerze', true],
			['ASSIETTE', 'haushalt', false], ['EPONGE', 'haushalt', false], ['CAROTTES', 'obst', false]
		]);
	});

	it('handles standalone Polish headings the same way', () => {
		const receipt = parseReceiptText(['BIEDRONKA', 'NABIAŁ', 'Mleko 2% 1l 3,49', 'PIECZYWO', 'Chleb żytni 4,99', 'CHEMIA', 'Płyn do naczyń 6,99', 'SUMA PLN 15,47'].map(line), { country: 'PL', ocr: true });
		expect(receipt.items.map(item => item.section)).toEqual(['milch', 'backwaren', 'haushalt']);
		expect(receipt.items.some(item => /NABIA|PIECZYWO|CHEMIA/iu.test(item.name))).toBe(false);
	});

	it('finds the department of names read by an engine on the photo lines', () => {
		const lines = ['>> BOUCHERIE TRAD.', 'MERGUEZ TRAD 9,09', '>> LEGUMES', 'POIREAUX 2,20'].map(line);
		expect(departmentsByText(['MERGUEZ TRAD', 'POIREAUX'], lines).map(department => department?.category)).toEqual(['fleisch', 'obst']);
	});
});
