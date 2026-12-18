import type { ShoppingSharingConsent } from '#lib/userSettingsTypes';

export const SHOPPING_SHARING_CATEGORIES = ['catalog', 'prices', 'receipts', 'history'] as const;
export type ShoppingSharingCategory = typeof SHOPPING_SHARING_CATEGORIES[number];
const AUDIENCES = ['participants', 'global'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates the `shoppingSharing` settings object. Known categories
 * (catalog|prices|receipts|history) hold optional booleans `participants` and
 * `global`; unknown keys are dropped. Returns null for any other shape.
 */
export function sanitizeShoppingSharing(value: unknown): ShoppingSharingConsent | null {
	if (!isRecord(value)) return null;
	const result: ShoppingSharingConsent = {};
	for (const category of SHOPPING_SHARING_CATEGORIES) {
		const consent = value[category];
		if (consent === undefined) continue;
		if (!isRecord(consent)) return null;
		const clean: { participants?: boolean; global?: boolean } = {};
		for (const audience of AUDIENCES) {
			const flag = consent[audience];
			if (flag === undefined) continue;
			if (typeof flag !== 'boolean') return null;
			clean[audience] = flag;
		}
		result[category] = clean;
	}
	return result;
}

/** Reads consent from a stored settings JSON string; malformed data shares nothing. */
export function readShoppingSharing(settingsJson: string | null): ShoppingSharingConsent {
	if (!settingsJson) return {};
	try {
		const settings = JSON.parse(settingsJson);
		return (isRecord(settings) ? sanitizeShoppingSharing(settings.shoppingSharing) : null) ?? {};
	} catch {
		return {};
	}
}

/**
 * The one consent rule for every shopping endpoint: the owner shares a category
 * with everyone ("global") or with people they share a shopping list with
 * ("participants", only when the request names such a list).
 */
export function sharingAllows(consent: ShoppingSharingConsent, category: ShoppingSharingCategory, isParticipant: boolean): boolean {
	const entry = consent[category];
	return entry?.global === true || (isParticipant && entry?.participants === true);
}

/** A product name may accompany shared prices only with catalog or prices consent. */
export function sharingAllowsProductName(consent: ShoppingSharingConsent, isParticipant: boolean): boolean {
	return sharingAllows(consent, 'catalog', isParticipant) || sharingAllows(consent, 'prices', isParticipant);
}

/** The only fields of another user's price that leave the server. */
export type SharedPriceDto = {
	price: number;
	quantity: number;
	unit: string | null;
	storeName: string | null;
	currency: string;
	purchasedAt: number;
	productName: string | null;
	sourceUsername: string | null;
};

export function toSharedPrice(
	row: { price: number; quantity: number; unit: string | null; storeName: string | null; currency: string; purchasedAt: number },
	productName: string | null,
	sourceUsername: string | null
): SharedPriceDto {
	return {
		price: row.price, quantity: row.quantity, unit: row.unit, storeName: row.storeName,
		currency: row.currency, purchasedAt: row.purchasedAt, productName, sourceUsername
	};
}
