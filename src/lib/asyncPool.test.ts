import { describe, expect, it } from 'vitest';
import { mapWithLimit, pastedLinesToSingleLine } from './asyncPool';
import { parseShoppingInput } from './shoppingVoiceParser';

describe('mapWithLimit', () => {
	it('never runs more than the limit at once and keeps the order', async () => {
		let running = 0, peak = 0;
		const results = await mapWithLimit(Array.from({ length: 48 }, (_, i) => i), 4, async (value) => {
			running++; peak = Math.max(peak, running);
			await new Promise(resolve => setTimeout(resolve, value % 3));
			running--;
			return value * 2;
		});
		expect(peak).toBe(4);
		expect(results).toEqual(Array.from({ length: 48 }, (_, i) => i * 2));
		expect(await mapWithLimit([], 4, async () => 1)).toEqual([]);
	});

	it('rejects when a task fails', async () => {
		await expect(mapWithLimit([1, 2, 3], 2, async (value) => { if (value === 2) throw new Error('x'); return value; })).rejects.toThrow('x');
	});
});

describe('pasted lines in a one-line field', () => {
	it('keeps every line as its own item', () => {
		const pasted = 'Mleko – 1 l\r\nMasło – 300 g\n\nCukier\n';
		expect(pastedLinesToSingleLine(pasted)).toBe('Mleko – 1 l; Masło – 300 g; Cukier');
		expect(parseShoppingInput(pastedLinesToSingleLine(pasted), { source: 'typed' })).toEqual([
			{ name: 'Mleko', quantityInfo: '1 l' }, { name: 'Masło', quantityInfo: '300 g' }, { name: 'Cukier', quantityInfo: '' }
		]);
	});
});
