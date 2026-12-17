export type PolishPluralCategory = 'one' | 'few' | 'many';

/** Polish cardinal plural categories following the runtime's CLDR data. */
export function polishPlural(count: number): PolishPluralCategory {
	const category = new Intl.PluralRules('pl').select(Math.abs(count));
	return category === 'one' ? 'one' : category === 'few' ? 'few' : 'many';
}
