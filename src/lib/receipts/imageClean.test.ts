import { describe, expect, it } from 'vitest';
import { cleanReceiptLuma, estimateSkew, lumaOf, normalizeBackground, rotateLuma, writeLuma } from './imagePrep';

const W = 600;
const H = 400;

/**
 * A synthetic receipt photo: light paper (200), lines of "print" (40) every 24 px,
 * tilted by `degrees`, with a crease shadow across it that darkens the paper and
 * the print by up to 55 % along a diagonal band.
 */
function photo(degrees = 0, crease = true): Uint8ClampedArray {
	const luma = new Uint8ClampedArray(W * H);
	const tan = Math.tan((degrees * Math.PI) / 180);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const row = y - x * tan;
		const inText = x > 40 && x < W - 40 && ((row % 24) + 24) % 24 < 6 && ((x / 9) | 0) % 4 !== 3;
		let value = inText ? 40 : 200;
		if (crease) {
			const distance = Math.abs(x - 1.2 * y - 50);
			value *= 1 - 0.55 * Math.max(0, 1 - distance / 70);
		}
		luma[y * W + x] = Math.round(value);
	}
	return luma;
}

const textMask = (degrees = 0) => {
	const clean = photo(degrees, false);
	return (index: number) => clean[index] < 100;
};

function stats(luma: Uint8ClampedArray, isText: (index: number) => boolean, area: (x: number, y: number) => boolean) {
	let paper = 255, print = 0;
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		if (!area(x, y)) continue;
		const index = y * W + x;
		if (isText(index)) print = Math.max(print, luma[index]); else paper = Math.min(paper, luma[index]);
	}
	return { paper, print };
}

const inCrease = (x: number, y: number) => Math.abs(x - 1.2 * y - 50) < 20 && x > 50 && x < W - 50;
const inside = (x: number, y: number) => x > 50 && x < W - 50 && y > 20 && y < H - 20;

describe('crease shadows', () => {
	it('starts with paper under the crease as dark as a global threshold for print', () => {
		const raw = photo();
		const { paper } = stats(raw, textMask(), inCrease);
		expect(paper).toBeLessThan(100);
	});

	it('brings the paper under a crease back to white and keeps the print dark', () => {
		const luma = photo();
		normalizeBackground(luma, W, H);
		const crease = stats(luma, textMask(), inCrease);
		const all = stats(luma, textMask(), inside);
		expect(crease.paper).toBeGreaterThan(200);
		expect(all.paper).toBeGreaterThan(200);
		expect(all.print).toBeLessThan(90);
	});

	it('leaves an empty white page white', () => {
		const luma = new Uint8ClampedArray(W * H).fill(230);
		normalizeBackground(luma, W, H);
		expect(luma.reduce((min, value) => Math.min(min, value), 255)).toBeGreaterThan(240);
	});
});

describe('tilt', () => {
	it('measures the tilt of the text lines', () => {
		expect(estimateSkew(photo(3, false), W, H)).toBeCloseTo(3, 0);
		expect(estimateSkew(photo(-2, false), W, H)).toBeCloseTo(-2, 0);
		expect(estimateSkew(photo(0, false), W, H)).toBe(0);
		// A long receipt photographed about 10° off (ARAVIE), beyond the old 6° limit.
		expect(estimateSkew(photo(-10, false), W, H)).toBeCloseTo(-10, 0);
	});

	it('straightens the photo so the lines are level', () => {
		const rotated = rotateLuma(photo(3, false), W, H, -3);
		expect(Math.abs(estimateSkew(rotated, W, H))).toBeLessThanOrEqual(0.3);
	});

	it('cleans and straightens a creased, tilted photo in one go', () => {
		const result = cleanReceiptLuma(photo(2.5), W, H);
		expect(result.skew).toBeCloseTo(2.5, 0);
		expect(Math.abs(estimateSkew(result.luma, W, H))).toBeLessThanOrEqual(0.3);
	});

	it('does not touch a level photo', () => {
		const luma = photo(0, false);
		const result = cleanReceiptLuma(luma, W, H);
		expect(result.skew).toBe(0);
		expect(result.luma).toBe(luma);
	});
});

describe('luma channel', () => {
	it('round-trips through RGBA pixels and keeps alpha', () => {
		const rgba = new Uint8ClampedArray([10, 10, 10, 255, 200, 200, 200, 128]);
		const luma = lumaOf(rgba);
		expect([...luma]).toEqual([10, 200]);
		writeLuma(rgba, new Uint8ClampedArray([0, 255]));
		expect([...rgba]).toEqual([0, 0, 0, 255, 255, 255, 255, 128]);
	});
});
