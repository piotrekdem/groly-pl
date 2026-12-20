import { isIP } from 'node:net';

/**
 * Shared IP address parsing for the outgoing-request policies (recipe import,
 * receipt engines). Only parsing lives here; each caller decides which ranges it
 * allows.
 */

/** Lower case, without URL brackets and without an IPv6 zone (`%eth0`). */
export function normalizeIp(rawAddress: string): string {
	return rawAddress.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
}

/** The dotted IPv4 address in `a.b.c.d` or `::ffff:a.b.c.d`, as written (unchecked parts). */
export function dottedIpv4(address: string): string | null {
	return address.match(/^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/)?.[1] ?? null;
}

/** The four octets of a dotted IPv4 address, or null when a part is out of range. */
export function ipv4Octets(dotted: string): number[] | null {
	const parts = dotted.split('.').map(Number);
	if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
	return parts;
}

/** The 16 bytes of an IPv6 address (with `::` and a trailing dotted IPv4 part), or null. */
export function ipv6Bytes(rawAddress: string): number[] | null {
	const address = normalizeIp(rawAddress);
	if (isIP(address) !== 6) return null;
	let text = address;
	const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
	if (dotted) {
		const octets = ipv4Octets(dotted[2]);
		if (!octets) return null;
		text = `${dotted[1]}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
	}
	const [head, rest] = text.includes('::') ? text.split('::') : [text, null];
	const groups = (part: string) => part ? part.split(':').map(group => parseInt(group, 16)) : [];
	const before = groups(head);
	const after = rest === null ? [] : groups(rest);
	const missing = 8 - before.length - after.length;
	if (missing < 0 || (rest === null && missing !== 0)) return null;
	const words = [...before, ...new Array(missing).fill(0), ...after];
	if (words.some(word => !Number.isInteger(word) || word < 0 || word > 0xffff)) return null;
	return words.flatMap(word => [word >> 8, word & 0xff]);
}
