import { describe, expect, it } from 'vitest';
import { inferReceiptLanguage, languageOfItemNames } from './receiptLanguage';
import { genericProductNames, headNounLocales } from '#lib/productNames/translate';
import { receiptSearchName } from '#lib/productNames/receiptName';

const LECLERC_NAMES = ['AROME VANILLE', 'CHAMPIGNON DE PARIS', 'HACHE 5% 2X250G', 'MAIS JEUNES GRAINS 1/2', 'MERGUEZ X6', 'CORNICHON'];

describe('inferReceiptLanguage', () => {
	it('keeps a language that is already known', () => {
		expect(inferReceiptLanguage({ language: 'de', storeName: 'E.Leclerc', currency: 'PLN' })).toBe('de');
	});

	it('takes the country, then the store chain, then the currency', () => {
		expect(inferReceiptLanguage({ country: 'BE', storeName: 'Biedronka' })).toBe('fr');
		expect(inferReceiptLanguage({ storeName: 'E.Leclerc', currency: 'PLN' })).toBe('fr');
		expect(inferReceiptLanguage({ storeName: 'REWE' })).toBe('de');
		expect(inferReceiptLanguage({ storeName: 'Lidl', currency: 'PLN' })).toBe('pl');
		expect(inferReceiptLanguage({ storeName: 'Lidl', currency: 'GBP' })).toBe('en');
	});

	it('reads the receipt keywords when the store and the currency are shared by several languages', () => {
		expect(inferReceiptLanguage({ storeName: 'Lidl', currency: 'EUR', lines: [{ text: 'TOTAL A PAYER 12,50' }, { text: 'MERCI DE VOTRE VISITE' }] })).toBe('fr');
	});

	it('falls back to the item names of an E.Leclerc receipt read by an AI engine or a QR link', () => {
		expect(inferReceiptLanguage({ currency: 'EUR', itemNames: LECLERC_NAMES })).toBe('fr');
		expect(inferReceiptLanguage({ itemNames: ['VOLLMILCH 1L', 'BIO KAROTTEN'] })).toBe('de');
		expect(inferReceiptLanguage({ itemNames: [] })).toBeNull();
		expect(inferReceiptLanguage({})).toBeNull();
	});

	it('gives up on a tie or on names every language shares', () => {
		expect(languageOfItemNames(['PIZZA', 'KETCHUP'])).toBeNull();
		expect(languageOfItemNames(['POIVRON', 'VOLLMILCH'])).toBeNull();
		// "MERGUEZ" is the same word in every language: it does not count.
		expect(languageOfItemNames(['MERGUEZ', 'MERGUEZ X6'])).toBeNull();
	});
});

describe('dictionary entries of the E.Leclerc receipt', () => {
	const generic = (name: string) => genericProductNames(receiptSearchName(name), 'fr');

	it('knows the four new entries in their main forms in all four languages', () => {
		expect(generic('HACHE 5% 2X250G')).toEqual({ pl: 'Mięso mielone', fr: 'Viande hachée', en: 'Minced meat', de: 'Hackfleisch' });
		expect(generic('MAIS JEUNES GRAINS 1/2')).toEqual({ pl: 'Kukurydza konserwowa', fr: 'Maïs doux', en: 'Tinned sweetcorn', de: 'Dosenmais' });
		expect(generic('MERGUEZ X6')).toEqual({ pl: 'Kiełbaski merguez', fr: 'Merguez', en: 'Merguez sausages', de: 'Merguez' });
		expect(generic('CORNICHON')).toEqual({ pl: 'Ogórki konserwowe', fr: 'Cornichons', en: 'Gherkins', de: 'Gewürzgurken' });
	});

	it('still maps AROME VANILLE and CHAMPIGNON DE PARIS, and plain MAIS stays sweetcorn', () => {
		expect(generic('AROME VANILLE')).toMatchObject({ pl: 'Aromat waniliowy', fr: 'Arôme vanille' });
		expect(generic('CHAMPIGNON DE PARIS')).toMatchObject({ pl: 'Pieczarki', fr: 'Champignons' });
		expect(generic('MAIS')).toMatchObject({ pl: 'Kukurydza', fr: 'Maïs' });
	});

	it('finds the head noun only in French for every line of the receipt but the shared MERGUEZ', () => {
		for (const name of LECLERC_NAMES.filter(name => !name.startsWith('MERGUEZ'))) expect(headNounLocales(receiptSearchName(name)), name).toEqual(['fr']);
		expect(headNounLocales('MERGUEZ')).toEqual(['pl', 'fr', 'en', 'de']);
	});
});
