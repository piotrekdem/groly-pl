// Whether receipt photos leave the home network, for the line on the scan screen
// and for users who asked to keep their receipts local.
//
// Azure always runs at Microsoft. An OpenAI-compatible address counts as the home
// network when it is written as a loopback or private IP, or as a name that only
// resolves inside a network (localhost, host.docker.internal, a single label such
// as "ollama", or .local/.lan/.internal/.home.arpa). Any other name counts as an
// external service: the notice is shown rather than missed.
import { isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import { users } from '#lib/db/schema';
import { classifyAddress } from './network';
import type { EngineSettingsRow } from './settings';

type Tx = any;

export type ExternalService = { engine: 'azure' | 'openai'; provider: string };

const PRESET_PROVIDERS: Record<string, string> = { gemini: 'Google Gemini', openrouter: 'OpenRouter' };

/** A host that can only be reached inside the home network (or on this server). */
export function homeNetworkHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/u, '').toLowerCase();
	if (!host) return false;
	if (isIP(host)) {
		const kind = classifyAddress(host);
		return kind === 'loopback' || kind === 'private';
	}
	if (!host.includes('.')) return true;
	return /(?:^|\.)(?:localhost|local|lan|internal|home\.arpa)$/u.test(host);
}

/** The service outside the home network that reads receipt photos, if the admin chose one. */
export function externalService(row: EngineSettingsRow): ExternalService | null {
	if (row.engine === 'azure') return { engine: 'azure', provider: 'Microsoft Azure' };
	if (row.engine !== 'openai') return null;
	let host = '';
	try { host = new URL(row.openaiBaseUrl ?? '').hostname; } catch { /* not configured yet */ }
	if (host && homeNetworkHost(host)) return null;
	const provider = PRESET_PROVIDERS[row.openaiPreset ?? ''] ?? (host || 'OpenAI');
	return { engine: 'openai', provider };
}

/** The user's own choice: "read my receipts only on this server". */
export function userReceiptsLocalOnly(tx: Tx, userId: string): boolean {
	const row = tx.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).get() as { settings: string | null } | undefined;
	if (!row?.settings) return false;
	try { return JSON.parse(row.settings)?.receiptsLocalOnly === true; } catch { return false; }
}
