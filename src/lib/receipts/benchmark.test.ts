import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatPhotoScores, photoExpectations, runPhotoBenchmark, type PhotoScore } from './benchmark';

// The floor every photo must keep: raised by each stage that improves the parser,
// never lowered without a reason written in the commit.
const FLOOR: Record<string, Partial<Record<'items' | 'amounts', number>> & Partial<Record<'gateOk' | 'totalOk' | 'itemsTotalOk' | 'dateOk' | 'storeOk', boolean>>> = {
	'photo-leclerc-fr': { items: 17, amounts: 15, totalOk: true, storeOk: true, gateOk: true },
	'photo-aravie-fr': { items: 20, amounts: 13, gateOk: true, storeOk: true, totalOk: true },
	'photo-aravie-fr-creased': { amounts: 11, gateOk: true, storeOk: true },
	'photo-castorama-fr': { amounts: 3, gateOk: true, storeOk: true, dateOk: true, totalOk: true, itemsTotalOk: true },
	'photo-kervi-fr-creased': { items: 9, amounts: 6, gateOk: true, storeOk: true, totalOk: true },
	'photo-leclerc-fr-fullres': { items: 17, amounts: 15, gateOk: true, storeOk: true, totalOk: true },
	'photo-aravie-fr-fullres': { items: 22, amounts: 18, gateOk: true, storeOk: true, totalOk: true }
};

describe('receipt photo benchmark', () => {
	const scores = runPhotoBenchmark();

	it('prints the scores', () => {
		console.log(`\n${formatPhotoScores(scores)}\n`);
		expect(scores).toHaveLength(Object.keys(photoExpectations()).length);
	});

	it('every expectation adds up to its printed total', () => {
		for (const [name, expected] of Object.entries(photoExpectations())) {
			const sum = expected.amounts.reduce((total, amount) => total + amount, 0);
			expect(Math.round(sum * 100) / 100, name).toBe(expected.total);
			expect(expected.amounts, name).toHaveLength(expected.lines);
		}
	});

	it('keeps the floor of every photo', () => {
		for (const score of scores) {
			const floor = FLOOR[score.name] ?? {};
			for (const [key, value] of Object.entries(floor)) {
				const actual = score[key as keyof PhotoScore];
				if (typeof value === 'boolean') expect(actual, `${score.name} ${key}`).toBe(value);
				else expect(actual as number, `${score.name} ${key}`).toBeGreaterThanOrEqual(value);
			}
		}
	});

	it('keeps no tax ids or phone numbers in the photo fixtures', () => {
		const files = readdirSync(new URL('./fixtures/', import.meta.url)).filter(file => file.startsWith('photo-') && file.endsWith('.tsv'));
		expect(files).toHaveLength(14);
		for (const file of files) {
			const words = readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').split('\n').map(row => row.split('\t')[11] ?? '').join(' ');
			expect(words, file).not.toMatch(/\d{14}/u);
			expect(words, file).not.toMatch(/(?<!\d)0\d[ .]\d{2}[ .]\d{2}[ .]\d{2}[ .]\d{2}(?!\d)/u);
			expect(words, file).not.toMatch(/FR\d{11}/u);
		}
	});
});
