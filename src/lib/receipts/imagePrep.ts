// Browser-side preparation of a receipt photo before it is sent for OCR:
// EXIF orientation, scaling to about 2000 px on the longer side, greyscale,
// removal of shadows from creases and folds (background normalisation with an
// adaptive contrast stretch), straightening of a slight tilt, and JPEG. All of
// it is plain canvas and array code: no library and no service. QR codes are read locally with ZBar (WebAssembly bundled with the app);
// their text is only parsed, a link in a QR code is never opened.
import { parseReceiptQr, type ReceiptQrResult } from './qr';

export const PREP_MAX_SIDE = 2000;
export const PREP_JPEG_QUALITY = 0.85;
/** Small photos and screenshots are enlarged at most this much: OCR needs ~30 px high letters. */
export const PREP_MAX_UPSCALE = 3;

/**
 * EXIF orientation (1-8) of a JPEG, 1 when there is none. Reads only the APP1
 * segment of the file header.
 */
export function exifOrientation(buffer: ArrayBuffer): number {
	const view = new DataView(buffer);
	if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return 1;
	let offset = 2;
	while (offset + 4 <= view.byteLength) {
		const marker = view.getUint16(offset);
		const size = view.getUint16(offset + 2);
		if (marker === 0xffe1 && offset + 10 <= view.byteLength && view.getUint32(offset + 4) === 0x45786966) {
			const tiff = offset + 10;
			if (tiff + 8 > view.byteLength) return 1;
			const little = view.getUint16(tiff) === 0x4949;
			const firstIfd = view.getUint32(tiff + 4, little);
			const entries = tiff + firstIfd;
			if (entries + 2 > view.byteLength) return 1;
			const count = view.getUint16(entries, little);
			for (let index = 0; index < count; index++) {
				const entry = entries + 2 + index * 12;
				if (entry + 10 > view.byteLength) return 1;
				if (view.getUint16(entry, little) === 0x0112) {
					const value = view.getUint16(entry + 8, little);
					return value >= 1 && value <= 8 ? value : 1;
				}
			}
			return 1;
		}
		// Start of scan: no EXIF before the image data.
		if (marker === 0xffda || (marker & 0xff00) !== 0xff00) return 1;
		offset += 2 + size;
	}
	return 1;
}

/** Width and height of a JPEG as stored (before any EXIF rotation); null if unknown. */
export function jpegSize(buffer: ArrayBuffer): { width: number; height: number } | null {
	const view = new DataView(buffer);
	if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return null;
	let offset = 2;
	while (offset + 9 <= view.byteLength) {
		const marker = view.getUint16(offset);
		if ((marker & 0xff00) !== 0xff00) return null;
		// SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC).
		if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
			return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
		}
		offset += 2 + view.getUint16(offset + 2);
	}
	return null;
}

/** A long receipt keeps up to this width (shorter side) instead of shrinking to `PREP_MAX_SIDE`... */
export const PREP_LONG_SHORT_SIDE = 1200;
/** ...as long as its longer side stays within this. */
export const PREP_LONG_MAX_SIDE = 4000;

/**
 * Output size: the longer side about `max` (small pictures enlarged up to 3x). A long,
 * narrow receipt is not shrunk below its own size while its shorter side is at most
 * 1200 px and its longer side 4000 px: shrunk to 2000 px its print would be too small
 * to read. Orientations 5-8 swap the sides.
 */
export function targetSize(width: number, height: number, orientation = 1, max = PREP_MAX_SIDE): { width: number; height: number } {
	const [w, h] = orientation >= 5 ? [height, width] : [width, height];
	const long = Math.max(w, h), short = Math.min(w, h);
	const kept = Math.min(1, PREP_LONG_SHORT_SIDE / short, PREP_LONG_MAX_SIDE / long);
	const scale = Math.min(PREP_MAX_UPSCALE, Math.max(max / long, kept));
	return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Canvas transform drawing a stored image upright for an EXIF orientation. */
export function orientationTransform(orientation: number, width: number, height: number): [number, number, number, number, number, number] {
	switch (orientation) {
		case 2: return [-1, 0, 0, 1, width, 0];
		case 3: return [-1, 0, 0, -1, width, height];
		case 4: return [1, 0, 0, -1, 0, height];
		case 5: return [0, 1, 1, 0, 0, 0];
		case 6: return [0, 1, -1, 0, height, 0];
		case 7: return [0, -1, -1, 0, height, width];
		case 8: return [0, -1, 1, 0, 0, width];
		default: return [1, 0, 0, 1, 0, 0];
	}
}

/** Greyscale in place (ITU-R BT.601 luma), alpha kept. */
export function toGrayscale(pixels: Uint8ClampedArray): Uint8ClampedArray {
	for (let index = 0; index < pixels.length; index += 4) {
		const luma = Math.round(0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2]);
		pixels[index] = pixels[index + 1] = pixels[index + 2] = luma;
	}
	return pixels;
}

/** Luma channel of greyscale RGBA pixels (one byte per pixel). */
export function lumaOf(pixels: Uint8ClampedArray): Uint8ClampedArray {
	const luma = new Uint8ClampedArray(pixels.length / 4);
	for (let index = 0; index < luma.length; index++) luma[index] = pixels[index * 4];
	return luma;
}

/** Writes a luma channel back into RGBA pixels (alpha kept). */
export function writeLuma(pixels: Uint8ClampedArray, luma: Uint8ClampedArray): Uint8ClampedArray {
	for (let index = 0; index < luma.length; index++) pixels[index * 4] = pixels[index * 4 + 1] = pixels[index * 4 + 2] = luma[index];
	return pixels;
}

/** Brightest-but-robust value of a histogram: its `share` quantile from the top. */
function upperQuantile(histogram: Uint32Array, count: number, share: number): number {
	let seen = 0;
	const target = count * share;
	for (let value = 255; value >= 0; value--) {
		seen += histogram[value];
		if (seen >= target) return value;
	}
	return 0;
}

/**
 * Removes shading from creases, folds and uneven light. The paper brightness is
 * estimated on a coarse grid (a bright quantile per cell, so print does not count
 * as background; a cell far darker than its neighbours takes their median), then every
 * pixel is divided by the background under it (interpolated between cells). Finally the contrast is
 * stretched so the darkest print is black. Works in place on a luma channel.
 */
export function normalizeBackground(luma: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
	if (!luma.length) return luma;
	const cell = Math.max(8, Math.round(Math.max(width, height) / 64));
	const columns = Math.ceil(width / cell);
	const rows = Math.ceil(height / cell);
	const grid = new Float32Array(columns * rows);
	const histogram = new Uint32Array(256);
	for (let gy = 0; gy < rows; gy++) {
		for (let gx = 0; gx < columns; gx++) {
			histogram.fill(0);
			let count = 0;
			for (let y = gy * cell; y < Math.min(height, (gy + 1) * cell); y++) {
				for (let x = gx * cell; x < Math.min(width, (gx + 1) * cell); x++) { histogram[luma[y * width + x]]++; count++; }
			}
			grid[gy * columns + gx] = upperQuantile(histogram, count, 0.3);
		}
	}
	const pass = (source: Float32Array, reduce: (values: number[]) => number) => {
		const out = new Float32Array(source.length);
		for (let gy = 0; gy < rows; gy++) for (let gx = 0; gx < columns; gx++) {
			const values: number[] = [];
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = gx + dx, y = gy + dy;
				if (x >= 0 && y >= 0 && x < columns && y < rows) values.push(source[y * columns + x]);
			}
			out[gy * columns + gx] = reduce(values);
		}
		return out;
	};
	// A cell much darker than its neighbours is covered by a logo or bold print, not by
	// a shadow: it takes their median. Shadow gradients pass unchanged.
	const medians = pass(grid, values => values.sort((a, b) => a - b)[values.length >> 1]);
	const background = grid.map((value, index) => value < medians[index] * 0.6 ? medians[index] : value);
	const at = (gx: number, gy: number) => background[Math.min(rows - 1, Math.max(0, gy)) * columns + Math.min(columns - 1, Math.max(0, gx))];
	const result = new Uint8ClampedArray(luma.length);
	const darkest = new Uint32Array(256);
	for (let y = 0; y < height; y++) {
		const fy = (y + 0.5) / cell - 0.5;
		const gy = Math.floor(fy);
		const ty = fy - gy;
		for (let x = 0; x < width; x++) {
			const fx = (x + 0.5) / cell - 0.5;
			const gx = Math.floor(fx);
			const tx = fx - gx;
			const paper = (at(gx, gy) * (1 - tx) + at(gx + 1, gy) * tx) * (1 - ty) + (at(gx, gy + 1) * (1 - tx) + at(gx + 1, gy + 1) * tx) * ty;
			const value = Math.min(255, Math.round((luma[y * width + x] * 255) / Math.max(paper, 24)));
			result[y * width + x] = value;
			darkest[value]++;
		}
	}
	// Adaptive contrast: the darkest 1 % of pixels (the print) becomes black.
	let low = 0;
	for (let seen = 0; low < 255; low++) { seen += darkest[low]; if (seen >= luma.length * 0.01) break; }
	low = Math.min(low, 200);
	for (let index = 0; index < luma.length; index++) luma[index] = Math.round(Math.max(0, result[index] - low) * 255 / (255 - low));
	return luma;
}

/** Largest tilt corrected, in degrees; a photo turned further is the reader's job. */
export const MAX_DESKEW_DEGREES = 12;
/** Bands of the picture measured on their own; the tilt is their median. */
const SKEW_BANDS = 6;

/** Dark pixels that are print: a lighter pixel a few pixels away on some side (not a dark table or shadow). */
function inkPoints(luma: Uint8ClampedArray, width: number, height: number, step: number): number[] {
	const reach = step * 2 + 2;
	const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 255 : luma[y * width + x]);
	const points: number[] = [];
	for (let y = 0; y < height; y += step) {
		for (let x = 0; x < width; x += step) {
			if (luma[y * width + x] >= 128) continue;
			if (Math.max(at(x - reach, y), at(x + reach, y), at(x, y - reach), at(x, y + reach)) < 170) continue;
			points.push(x, y);
		}
	}
	return points;
}

/** Angle in degrees at which the points line up in rows best (sum of squared row counts). */
function bestAngle(points: number[], bin: number): number {
	const score = (degrees: number) => {
		const tan = Math.tan((degrees * Math.PI) / 180);
		const bins = new Map<number, number>();
		for (let index = 0; index < points.length; index += 2) {
			const key = Math.round((points[index + 1] - points[index] * tan) / bin);
			bins.set(key, (bins.get(key) ?? 0) + 1);
		}
		let total = 0;
		for (const value of bins.values()) total += value * value;
		return total;
	};
	let best = 0, bestScore = score(0);
	for (let degrees = -MAX_DESKEW_DEGREES; degrees <= MAX_DESKEW_DEGREES; degrees += 0.5) {
		const value = score(degrees);
		if (value > bestScore) { best = degrees; bestScore = value; }
	}
	const coarse = best;
	for (let degrees = coarse - 0.5; degrees <= coarse + 0.5; degrees += 0.1) {
		const value = score(degrees);
		if (value > bestScore) { best = degrees; bestScore = value; }
	}
	return best;
}

/**
 * Tilt of the text lines in degrees (positive: lines fall to the right), by the
 * projection profile: the angle at which rows of print line up best. Only print
 * counts (dark pixels next to lighter paper), rows are three samples high so the
 * pixel grid itself does not favour 0°, and the picture is measured in bands whose
 * median is taken, so a creased or curved receipt is not decided by one part.
 * Returns 0 for less than a quarter of a degree.
 */
export function estimateSkew(luma: Uint8ClampedArray, width: number, height: number): number {
	const step = Math.max(1, Math.ceil(width / 700));
	const points = inkPoints(luma, width, height, step);
	if (points.length < 80) return 0;
	const angles: number[] = [];
	for (let band = 0; band < SKEW_BANDS; band++) {
		const top = (height * band) / SKEW_BANDS, bottom = (height * (band + 1)) / SKEW_BANDS;
		const inBand: number[] = [];
		for (let index = 0; index < points.length; index += 2) if (points[index + 1] >= top && points[index + 1] < bottom) inBand.push(points[index], points[index + 1]);
		if (inBand.length >= 80) angles.push(bestAngle(inBand, step * 3));
	}
	if (!angles.length) return 0;
	angles.sort((a, b) => a - b);
	const middle = angles.length >> 1;
	const best = Math.round((angles.length % 2 ? angles[middle] : (angles[middle - 1] + angles[middle]) / 2) * 10) / 10;
	return Math.abs(best) < 0.25 ? 0 : best;
}

/** Turns a luma channel by `degrees` about its centre (bilinear, white outside); same size. */
export function rotateLuma(luma: Uint8ClampedArray, width: number, height: number, degrees: number): Uint8ClampedArray {
	if (!degrees) return luma;
	const radians = (degrees * Math.PI) / 180;
	const cos = Math.cos(radians), sin = Math.sin(radians);
	const cx = width / 2, cy = height / 2;
	const out = new Uint8ClampedArray(luma.length);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			// Source of this pixel: the inverse rotation.
			const sx = cos * (x - cx) + sin * (y - cy) + cx;
			const sy = -sin * (x - cx) + cos * (y - cy) + cy;
			const x0 = Math.floor(sx), y0 = Math.floor(sy);
			if (x0 < 0 || y0 < 0 || x0 + 1 >= width || y0 + 1 >= height) { out[y * width + x] = 255; continue; }
			const tx = sx - x0, ty = sy - y0;
			const top = luma[y0 * width + x0] * (1 - tx) + luma[y0 * width + x0 + 1] * tx;
			const bottom = luma[(y0 + 1) * width + x0] * (1 - tx) + luma[(y0 + 1) * width + x0 + 1] * tx;
			out[y * width + x] = Math.round(top * (1 - ty) + bottom * ty);
		}
	}
	return out;
}

/** Crease shadows out, then the tilt straightened; returns the new luma channel and the angle. */
export function cleanReceiptLuma(luma: Uint8ClampedArray, width: number, height: number): { luma: Uint8ClampedArray; skew: number } {
	normalizeBackground(luma, width, height);
	const skew = estimateSkew(luma, width, height);
	return { luma: skew ? rotateLuma(luma, width, height, -skew) : luma, skew };
}

export type PreparedReceiptImage = {
	/** Greyscale JPEG to send to /api/shopping-hub/receipts/scan. */
	blob: Blob;
	width: number;
	height: number;
	/** Parsed QR codes found on the photo (Polish fiscal data, store links). */
	qr: ReceiptQrResult[];
};

/** Decodes the photo without a blob: URL (the app's CSP allows no blob: images). */
async function loadImage(file: Blob): Promise<ImageBitmap> {
	try {
		return await createImageBitmap(file, { imageOrientation: 'from-image' });
	} catch {
		return createImageBitmap(file);
	}
}

/** QR codes on the prepared picture, read locally; failures only mean "no QR". */
async function readQrCodes(data: ImageData): Promise<ReceiptQrResult[]> {
	try {
		const { scanImageData } = await import('@undecaf/zbar-wasm');
		const symbols = await scanImageData(data);
		return symbols
			.filter(symbol => symbol.typeName === 'ZBAR_QRCODE')
			.map(symbol => parseReceiptQr(symbol.decode()))
			.filter(result => result.kind !== 'unknown' && result.kind !== 'product_ean');
	} catch {
		return [];
	}
}

/**
 * Prepares a photo: upright (EXIF), about 2000 px (a long receipt up to 1200 x 4000), greyscale, crease shadows
 * removed and a slight tilt straightened, as JPEG, and reads the QR codes on it.
 * Runs in the browser only; nothing leaves the device here.
 */
export async function prepareReceiptImage(file: File): Promise<PreparedReceiptImage> {
	const buffer = await file.arrayBuffer();
	const orientation = exifOrientation(buffer);
	const stored = jpegSize(buffer);
	const image = await loadImage(file);
	// Browsers apply the EXIF orientation when decoding with imageOrientation 'from-image'.
	// Rotate by hand only when this one evidently did not: sides not swapped for 5-8.
	const applied = orientation === 1 || !stored || (orientation >= 5 ? image.width === stored.height : true);
	const effective = applied ? 1 : orientation;
	const size = targetSize(image.width, image.height, effective);
	const canvas = document.createElement('canvas');
	canvas.width = size.width;
	canvas.height = size.height;
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('unsupported_image');
	const [drawWidth, drawHeight] = effective >= 5 ? [size.height, size.width] : [size.width, size.height];
	context.setTransform(...orientationTransform(effective, drawWidth, drawHeight));
	context.drawImage(image, 0, 0, drawWidth, drawHeight);
	context.setTransform(1, 0, 0, 1, 0, 0);
	image.close();
	const data = context.getImageData(0, 0, size.width, size.height);
	toGrayscale(data.data);
	// QR codes are read from the plain greyscale picture, before any clean-up.
	const qr = await readQrCodes(data);
	const cleaned = cleanReceiptLuma(lumaOf(data.data), size.width, size.height);
	writeLuma(data.data, cleaned.luma);
	context.putImageData(data, 0, 0);
	const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('unsupported_image')), 'image/jpeg', PREP_JPEG_QUALITY));
	return { blob, width: size.width, height: size.height, qr };
}

/** Height in pixels of an item row on the prepared picture, from the OCR word boxes. */
export type RowBox = { top: number; height: number };

/** Part of the prepared picture to show for a row: the row with half a row above and below, inside the picture. */
export function rowCrop(box: RowBox, pictureHeight: number): { top: number; height: number } {
	const margin = Math.max(6, Math.round(box.height * 0.5));
	const top = Math.max(0, Math.round(box.top - margin));
	const bottom = Math.min(pictureHeight, Math.round(box.top + box.height + margin));
	return { top, height: Math.max(1, bottom - top) };
}

/**
 * Pictures of item rows cut from the prepared photo, as data: URLs (the app's CSP
 * allows no blob: images), so a row to check can be compared with the receipt.
 * Runs in the browser only; nothing leaves the device.
 */
export async function cropRows(photo: Blob, boxes: RowBox[], width = 640): Promise<string[]> {
	const image = await loadImage(photo);
	try {
		const scale = Math.min(1, width / image.width);
		return boxes.map(box => {
			const crop = rowCrop(box, image.height);
			const canvas = document.createElement('canvas');
			canvas.width = Math.round(image.width * scale);
			canvas.height = Math.max(1, Math.round(crop.height * scale));
			canvas.getContext('2d')?.drawImage(image, 0, crop.top, image.width, crop.height, 0, 0, canvas.width, canvas.height);
			return canvas.toDataURL('image/jpeg', 0.8);
		});
	} finally {
		image.close();
	}
}
