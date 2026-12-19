// Rebuilds receipt lines from OCR word boxes. Tesseract often reads the price
// column of a receipt as a separate block; on a slanted or creased photo the
// price of one item can then sit closer to the next name than to its own, and a
// receipt comes out shifted by one line. Here every word is placed by its own
// box: the slant is measured from the words Tesseract did put on one line, the
// vertical centres are corrected for it, and words whose corrected centres lie
// within about half a text height of each other form one line.

export type WordBox = { text: string; confidence: number; left: number; top: number; width: number; height: number };
/** A word with the Tesseract line it came in (block.paragraph.line), used only to measure the slant. */
export type KeyedWord = WordBox & { group?: string };
export type WordLine<W extends WordBox = WordBox> = { text: string; confidence: number; words: W[] };

const median = (values: number[]) => {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const centreX = (word: WordBox) => word.left + word.width / 2;
const centreY = (word: WordBox) => word.top + word.height / 2;

/** Largest slant accepted (about 8.5°); beyond that the photo is turned, not slanted. */
export const MAX_SLOPE = 0.15;

/**
 * Slant of the text as dy/dx, from the lines Tesseract read with at least two
 * words spread over more than three text heights (median of their slopes).
 */
export function textSlope(words: KeyedWord[]): number {
	const slope = median(groupSlopes(words).map(sample => sample.slope));
	return Math.abs(slope) <= MAX_SLOPE ? slope : 0;
}

/** Slant of every Tesseract line that can be measured, with the height it sits at. */
function groupSlopes(words: KeyedWord[]): Array<{ y: number; slope: number }> {
	const groups = new Map<string, KeyedWord[]>();
	for (const word of words) {
		if (!word.group) continue;
		const list = groups.get(word.group) ?? [];
		list.push(word);
		groups.set(word.group, list);
	}
	const height = median(words.map(word => word.height)) || 1;
	const samples: Array<{ y: number; slope: number }> = [];
	for (const group of groups.values()) {
		if (group.length < 2) continue;
		const xs = group.map(centreX);
		const ys = group.map(centreY);
		const spread = Math.max(...xs) - Math.min(...xs);
		if (spread < height * 3) continue;
		const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
		const meanY = ys.reduce((a, b) => a + b, 0) / ys.length;
		let num = 0, den = 0;
		for (let index = 0; index < xs.length; index++) {
			num += (xs[index] - meanX) * (ys[index] - meanY);
			den += (xs[index] - meanX) ** 2;
		}
		if (den > 0 && Math.abs(num / den) <= MAX_SLOPE) samples.push({ y: meanY, slope: num / den });
	}
	return samples;
}

/** Lines measured around a height for its local slant; fewer fall back to the slant of the whole photo. */
const LOCAL_SAMPLES = 3;
/** Half the height of the band measured around a word, in text heights. */
const LOCAL_WINDOW = 12;

/**
 * Slant of the text at each height of the photo. A curved or creased receipt bends
 * its lines differently from top to bottom, so every word is straightened with the
 * median slant of the Tesseract lines within about a dozen text lines of it; where
 * too few were measured, the slant of the whole photo is used.
 */
export function slopeField(words: KeyedWord[]): (y: number) => number {
	const samples = groupSlopes(words);
	const global = textSlope(words);
	if (samples.length < LOCAL_SAMPLES * 2) return () => global;
	const window = (median(words.map(word => word.height)) || 1) * LOCAL_WINDOW;
	return (y: number) => {
		const near = samples.filter(sample => Math.abs(sample.y - y) <= window).map(sample => sample.slope);
		return near.length >= LOCAL_SAMPLES ? median(near) : global;
	};
}

const overlapsHorizontally = (a: WordBox, b: WordBox) => {
	const overlap = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
	return overlap > Math.min(a.width, b.width) * 0.5;
};

/** Groups word boxes into lines in reading order, correcting for the slant of the text (one number, or by height). */
export function groupWordsIntoLines<W extends KeyedWord>(words: W[], slope: number | ((y: number) => number) = slopeField(words)): WordLine<W>[] {
	if (!words.length) return [];
	const height = median(words.map(word => word.height)) || 1;
	const slopeAt = typeof slope === 'number' ? () => slope : slope;
	const placed = words.map(word => ({ word, y: centreY(word) - slopeAt(centreY(word)) * centreX(word) })).sort((a, b) => a.y - b.y || a.word.left - b.word.left);
	const lines: Array<{ y: number; words: W[] }> = [];
	for (const { word, y } of placed) {
		const tolerance = Math.max(height, word.height) * 0.55;
		// The nearest open line within the tolerance whose words leave room for this one.
		let best: { y: number; words: W[] } | null = null;
		for (let index = lines.length - 1; index >= 0 && index >= lines.length - 3; index--) {
			const line = lines[index];
			if (Math.abs(line.y - y) > tolerance) continue;
			if (line.words.some(other => overlapsHorizontally(other, word))) continue;
			if (!best || Math.abs(line.y - y) < Math.abs(best.y - y)) best = line;
		}
		if (best) {
			best.y = (best.y * best.words.length + y) / (best.words.length + 1);
			best.words.push(word);
		} else lines.push({ y, words: [word] });
	}
	return lines
		.sort((a, b) => a.y - b.y)
		.map(line => {
			const sorted = [...line.words].sort((a, b) => a.left - b.left);
			return {
				text: sorted.map(word => word.text).join(' '),
				confidence: Math.round(sorted.reduce((sum, word) => sum + word.confidence, 0) / sorted.length),
				words: sorted
			};
		});
}
