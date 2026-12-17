import { describe, expect, it } from 'vitest';
import { shoppingHubText } from './shoppingHubI18n';

describe('Shopping Price Hub translations', () => {
	it('returns Polish and French source text unchanged', () => {
		expect(shoppingHubText('Dodaj produkt', 'Ajouter un produit', 'pl')).toBe('Dodaj produkt');
		expect(shoppingHubText('Dodaj produkt', 'Ajouter un produit', 'fr')).toBe('Ajouter un produit');
	});

	it('provides English and German translations for common actions', () => {
		expect(shoppingHubText('Dodaj produkt', 'Ajouter un produit', 'en')).toBe('Add product');
		expect(shoppingHubText('Dodaj produkt', 'Ajouter un produit', 'de')).toBe('Produkt hinzufügen');
		expect(shoppingHubText('Historia cen', 'Historique des prix', 'en')).toBe('Price history');
		expect(shoppingHubText('Historia cen', 'Historique des prix', 'de')).toBe('Preisverlauf');
	});

	it('uses French as a safe fallback for untranslated hub copy', () => {
		expect(shoppingHubText('Nieznany tekst', 'Texte français', 'en')).toBe('Texte français');
	});
});
