// Browser-side preparation of a receipt photo before it is sent for OCR:
// EXIF orientation, scaling to about 2000 px on the longer side, greyscale and
// JPEG. QR codes are read locally with ZBar (WebAssembly bundled with the app);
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

/** Output size: the longer side about `max` (small pictures enlarged up to 3x). Orientations 5-8 swap the sides. */
export function targetSize(width: number, height: number, orientation = 1, max = PREP_MAX_SIDE): { width: number; height: number } {
	const [w, h] = orientation >= 5 ? [height, width] : [width, height];
	const scale = Math.min(PREP_MAX_UPSCALE, max / Math.max(w, h));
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
 * Prepares a photo: upright (EXIF), at most 2000 px, greyscale JPEG, and reads
 * the QR codes on it. Runs in the browser only; nothing leaves the device here.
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
	context.putImageData(data, 0, 0);
	const qr = await readQrCodes(data);
	const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('unsupported_image')), 'image/jpeg', PREP_JPEG_QUALITY));
	return { blob, width: size.width, height: size.height, qr };
}
