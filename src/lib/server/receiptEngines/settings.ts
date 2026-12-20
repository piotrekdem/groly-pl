// Settings of the receipt engine (one row), its audit log and usage counters.
//
// API keys are kept as secretBox envelopes bound to their field. What leaves this
// module for the API is the public view: masks ("••••abcd"), the time a key was set
// and whether it can still be opened. Writes are for administrators only; the
// endpoints check adminGuard on the server, this module trusts its caller.
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { generateId } from '#lib/auth';
import { appMeta, receiptEngineAudit, receiptEngineSettings, receiptEngineUsage } from '#lib/db/schema';
import { SecretUnreadable, maskSecret, type SecretBox } from '#lib/server/secretBox';
import { EngineNetworkError, parseEngineUrl, resolveEngineTarget, type EngineNetworkCode } from './network';

type Tx = any;

export const ENGINES = ['tesseract', 'local_model', 'azure', 'openai'] as const;
export type EngineId = typeof ENGINES[number];
export const ENGINE_MODES = ['when_needed', 'always'] as const;
export type EngineMode = typeof ENGINE_MODES[number];
export const OPENAI_PRESETS = ['gemini', 'openrouter', 'ollama', 'llama_server', 'custom'] as const;
export type OpenAiPreset = typeof OPENAI_PRESETS[number];
export const LOCAL_PROCESS_MODES = ['on_demand', 'always_on'] as const;
/** Engines that send the photo off this server, and need the administrator's consent. */
export const SENDING_ENGINES: readonly EngineId[] = ['azure', 'openai'];
/** Fields holding an API key. */
export const KEY_FIELDS = ['azureKey', 'openaiKey'] as const;
export type KeyField = typeof KEY_FIELDS[number];

const SETTINGS_ID = 'default';
const URL_MAX = 300;
const MODEL_MAX = 120;
const KEY_MAX = 512;
const LIMIT_MAX = 1_000_000;
const AUDIT_SHOWN = 50;

export type EngineSettingsRow = typeof receiptEngineSettings.$inferSelect;

/** Additional data a key's envelope is bound to: its engine and field. */
export const keyAad = (field: KeyField) => `receipt_engine:${field === 'azureKey' ? 'azure' : 'openai'}:apiKey`;

const DEFAULTS = (now: number): EngineSettingsRow => ({
	id: SETTINGS_ID, engine: 'tesseract', mode: 'when_needed', consentAt: null,
	azureEndpoint: null, azureKey: null, azureKeySetAt: null,
	openaiPreset: null, openaiBaseUrl: null, openaiModel: null, openaiKey: null, openaiKeySetAt: null,
	allowLoopback: false, monthlyLimit: null, userDailyLimit: null,
	localProcessMode: 'on_demand', localModel: null, updatedAt: now, updatedBy: null
});

/** The settings row, or the defaults (built-in engine) when none was saved. */
export function readEngineSettings(tx: Tx, now = Date.now()): EngineSettingsRow {
	return tx.select().from(receiptEngineSettings).where(eq(receiptEngineSettings.id, SETTINGS_ID)).get() ?? DEFAULTS(now);
}

export type KeyState = { mask: string | null; setAt: number | null; unreadable: boolean };

/** A stored key as the API may show it: its mask, when it was set, and whether it still opens. */
export function keyState(row: EngineSettingsRow, field: KeyField, box: SecretBox | null): KeyState {
	const envelope = row[field];
	const setAt = field === 'azureKey' ? row.azureKeySetAt : row.openaiKeySetAt;
	if (!envelope) return { mask: null, setAt: null, unreadable: false };
	const plain = openKey(row, field, box);
	return plain === null ? { mask: null, setAt, unreadable: true } : { mask: maskSecret(plain), setAt, unreadable: false };
}

/** A stored key in plain text for an engine call, or null when absent or unreadable. Never log it. */
export function openKey(row: EngineSettingsRow, field: KeyField, box: SecretBox | null): string | null {
	const envelope = row[field];
	if (!envelope || !box) return null;
	try {
		return box.open(envelope, keyAad(field));
	} catch (failure) {
		if (failure instanceof SecretUnreadable) return null;
		throw failure;
	}
}

export type PublicEngineSettings = Omit<EngineSettingsRow, 'id' | KeyField | 'azureKeySetAt' | 'openaiKeySetAt' | 'updatedBy'> & {
	consent: boolean;
	azureKey: KeyState;
	openaiKey: KeyState;
};

/** The settings for the admin API: everything but key values. */
export function publicEngineSettings(row: EngineSettingsRow, box: SecretBox | null): PublicEngineSettings {
	const { id: _id, azureKey: _azure, openaiKey: _openai, azureKeySetAt: _azureAt, openaiKeySetAt: _openaiAt, updatedBy: _by, ...rest } = row;
	return { ...rest, consent: row.consentAt !== null, azureKey: keyState(row, 'azureKey', box), openaiKey: keyState(row, 'openaiKey', box) };
}

export type EngineSettingsPatch = Partial<{
	engine: EngineId; mode: EngineMode; consent: boolean;
	azureEndpoint: string | null; openaiPreset: OpenAiPreset | null; openaiBaseUrl: string | null; openaiModel: string | null;
	allowLoopback: boolean; monthlyLimit: number | null; userDailyLimit: number | null;
	localProcessMode: typeof LOCAL_PROCESS_MODES[number]; localModel: string | null;
	/** CPU threads of the local model (-t / -tb); null: the default (half the CPU, 1–4). */
	localThreads: number | null;
}> & {
	/** New key values (sealed on save); a key not named stays as it is. */
	keys: Partial<Record<KeyField, string>>;
	/** Keys to delete. */
	removeKeys: KeyField[];
};

export type ValidationFailure = { ok: false; code: 'invalid_settings'; field: string };
export type ValidationResult = { ok: true; value: EngineSettingsPatch } | ValidationFailure;

const fail = (field: string): ValidationFailure => ({ ok: false, code: 'invalid_settings', field });

/**
 * The address of an engine as typed: http(s), no user name or password in it, no
 * fragment, at most 300 characters. Whether the host may be reached is decided by
 * the network policy (network.ts) on save and on every request.
 */
export function engineUrlSyntax(value: string): string | null {
	const text = value.trim();
	if (!text || text.length > URL_MAX || /\s/u.test(text)) return null;
	let url: URL;
	try { url = parseEngineUrl(text); } catch { return null; }
	return url.toString().replace(/\/$/u, '');
}

/**
 * The network policy on save: every engine address that the patch sets, or that a
 * change of the loopback switch affects, must pass `resolveEngineTarget` with the
 * switch as it will be after the save.
 */
export async function checkEngineAddresses(current: EngineSettingsRow, patch: EngineSettingsPatch): Promise<{ ok: true } | { ok: false; code: EngineNetworkCode; field: string }> {
	const allowLoopback = patch.allowLoopback ?? current.allowLoopback;
	for (const field of ['azureEndpoint', 'openaiBaseUrl'] as const) {
		const url = patch[field] !== undefined ? patch[field] : patch.allowLoopback !== undefined ? current[field] : null;
		if (!url) continue;
		try { await resolveEngineTarget(url, { allowLoopback }); } catch (error) {
			if (error instanceof EngineNetworkError) return { ok: false, code: error.code, field };
			throw error;
		}
	}
	return { ok: true };
}

/**
 * The fields of a PUT body. A key field: a non-empty string sets the key, an empty
 * string or absence keeps it, `removeKeys` deletes. Unknown fields are refused, so a
 * typo never passes silently.
 */
export function validateEngineSettings(body: unknown): ValidationResult {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('body');
	const input = body as Record<string, unknown>;
	const allowed = new Set(['engine', 'mode', 'consent', 'azureEndpoint', 'azureKey', 'openaiPreset', 'openaiBaseUrl', 'openaiModel', 'openaiKey',
		'allowLoopback', 'monthlyLimit', 'userDailyLimit', 'localProcessMode', 'localModel', 'localThreads', 'removeKeys']);
	for (const key of Object.keys(input)) if (!allowed.has(key)) return fail(key);
	const value: EngineSettingsPatch = { keys: {}, removeKeys: [] };
	const has = (key: string) => input[key] !== undefined;
	const oneOf = <T extends string>(key: string, options: readonly T[]): T | undefined | false => {
		if (!has(key)) return undefined;
		return options.includes(input[key] as T) ? input[key] as T : false;
	};
	const engine = oneOf('engine', ENGINES); if (engine === false) return fail('engine'); if (engine) value.engine = engine;
	const mode = oneOf('mode', ENGINE_MODES); if (mode === false) return fail('mode'); if (mode) value.mode = mode;
	const processMode = oneOf('localProcessMode', LOCAL_PROCESS_MODES); if (processMode === false) return fail('localProcessMode'); if (processMode) value.localProcessMode = processMode;
	for (const key of ['consent', 'allowLoopback'] as const) {
		if (!has(key)) continue;
		if (typeof input[key] !== 'boolean') return fail(key);
		value[key] = input[key] as boolean;
	}
	for (const key of ['azureEndpoint', 'openaiBaseUrl'] as const) {
		if (!has(key)) continue;
		if (input[key] === null || input[key] === '') { value[key] = null; continue; }
		const url = typeof input[key] === 'string' ? engineUrlSyntax(input[key] as string) : null;
		if (!url) return fail(key);
		value[key] = url;
	}
	if (has('openaiPreset')) {
		if (input.openaiPreset === null) value.openaiPreset = null;
		else if (OPENAI_PRESETS.includes(input.openaiPreset as OpenAiPreset)) value.openaiPreset = input.openaiPreset as OpenAiPreset;
		else return fail('openaiPreset');
	}
	for (const key of ['openaiModel', 'localModel'] as const) {
		if (!has(key)) continue;
		if (input[key] === null || input[key] === '') { value[key] = null; continue; }
		const text = typeof input[key] === 'string' ? (input[key] as string).trim() : '';
		if (!text || text.length > MODEL_MAX || !/^[\p{L}\p{N}._:/@+-]+$/u.test(text)) return fail(key);
		value[key] = text;
	}
	for (const key of ['monthlyLimit', 'userDailyLimit'] as const) {
		if (!has(key)) continue;
		if (input[key] === null) { value[key] = null; continue; }
		if (typeof input[key] !== 'number' || !Number.isInteger(input[key]) || (input[key] as number) < 1 || (input[key] as number) > LIMIT_MAX) return fail(key);
		value[key] = input[key] as number;
	}
	if (has('localThreads')) {
		const threads = input.localThreads;
		if (threads === null) value.localThreads = null;
		else if (typeof threads === 'number' && Number.isInteger(threads) && threads >= 1 && threads <= MAX_LOCAL_THREADS) value.localThreads = threads;
		else return fail('localThreads');
	}
	for (const key of KEY_FIELDS) {
		if (!has(key) || input[key] === '') continue;
		const text = typeof input[key] === 'string' ? (input[key] as string).trim() : '';
		// Printable ASCII only: a pasted key with a line break or a stray character is refused.
		if (!text || text.length > KEY_MAX || !/^[\x21-\x7e]+$/u.test(text)) return fail(key);
		value.keys[key] = text;
	}
	if (has('removeKeys')) {
		const list = input.removeKeys;
		if (!Array.isArray(list) || list.some(item => !KEY_FIELDS.includes(item as KeyField))) return fail('removeKeys');
		value.removeKeys = [...new Set(list as KeyField[])];
		if (value.removeKeys.some(field => value.keys[field])) return fail('removeKeys');
	}
	return { ok: true, value };
}

export type SaveFailure = { ok: false; code: 'consent_required' | 'secret_box_unavailable'; field: string };

/**
 * Applies a validated patch: seals new keys, checks the consent of a sending engine,
 * writes the row and one audit entry naming the changed fields (a key appears as
 * "azureKey: changed", never with its value).
 */
export function saveEngineSettings(tx: Tx, userId: string, patch: EngineSettingsPatch, box: SecretBox | null, now = Date.now()): { ok: true; row: EngineSettingsRow } | SaveFailure {
	const current = readEngineSettings(tx, now);
	const next: EngineSettingsRow = { ...current, updatedAt: now, updatedBy: userId };
	const changed: Record<string, unknown> = {};
	const { keys, removeKeys, consent, localThreads, ...plain } = patch;
	for (const [key, value] of Object.entries(plain) as Array<[keyof EngineSettingsRow, unknown]>) {
		if (value === undefined || current[key] === value) continue;
		(next as Record<string, unknown>)[key] = value;
		changed[key] = value;
	}
	if (consent !== undefined && consent !== (current.consentAt !== null)) {
		next.consentAt = consent ? now : null;
		changed.consent = consent;
	}
	for (const field of KEY_FIELDS) {
		const at = field === 'azureKey' ? 'azureKeySetAt' : 'openaiKeySetAt';
		if (keys[field]) {
			if (!box) return { ok: false, code: 'secret_box_unavailable', field };
			next[field] = box.seal(keys[field]!, keyAad(field));
			next[at] = now;
			changed[field] = 'changed';
		} else if (removeKeys.includes(field) && current[field]) {
			next[field] = null;
			next[at] = null;
			changed[field] = 'removed';
		}
	}
	// A sending engine needs the consent the moment it becomes the active one.
	if (SENDING_ENGINES.includes(next.engine) && next.consentAt === null) return { ok: false, code: 'consent_required', field: 'consent' };
	// The thread count lives in app_meta (no column of its own).
	if (localThreads !== undefined && localThreads !== readLocalThreads(tx)) {
		if (localThreads === null) tx.delete(appMeta).where(eq(appMeta.key, LOCAL_THREADS_META_KEY)).run();
		else tx.insert(appMeta).values({ key: LOCAL_THREADS_META_KEY, value: String(localThreads) })
			.onConflictDoUpdate({ target: appMeta.key, set: { value: String(localThreads) } }).run();
		changed.localThreads = localThreads ?? 'default';
	}
	if (!Object.keys(changed).length) return { ok: true, row: current };
	tx.insert(receiptEngineSettings).values(next).onConflictDoUpdate({ target: receiptEngineSettings.id, set: { ...next, id: undefined } }).run();
	audit(tx, userId, 'settings_changed', changed, now);
	return { ok: true, row: next };
}

/** One audit entry; `detail` must hold no secret (callers pass field names and plain settings). */
export function audit(tx: Tx, userId: string | null, action: string, detail: Record<string, unknown> | null, now = Date.now()): void {
	tx.insert(receiptEngineAudit).values({ id: generateId(16), userId, action, detail: detail ? JSON.stringify(detail) : null, createdAt: now }).run();
}

export type AuditEntry = { action: string; detail: Record<string, unknown> | null; createdAt: number; userId: string | null };

/** The newest audit entries, for the admin panel. */
export function auditLog(tx: Tx, limit = AUDIT_SHOWN): AuditEntry[] {
	return (tx.select().from(receiptEngineAudit).orderBy(desc(receiptEngineAudit.createdAt)).limit(limit).all() as Array<typeof receiptEngineAudit.$inferSelect>)
		.map(row => ({ action: row.action, detail: row.detail ? JSON.parse(row.detail) : null, createdAt: row.createdAt, userId: row.userId }));
}

/** Local calendar day "2026-12-20" and month "2026-12" of a time. */
export const usageDay = (at: number) => {
	const date = new Date(at);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const usageMonth = (at: number) => usageDay(at).slice(0, 7);

export type UsageOutcome = 'success' | 'failure' | 'fallback';

/** Counts one request to an engine for a user, and how it ended. */
export function recordUsage(tx: Tx, engine: EngineId, userId: string, outcome: UsageOutcome, now = Date.now()): void {
	const column = outcome === 'success' ? 'successes' : outcome === 'failure' ? 'failures' : 'fallbacks';
	const counts = { requests: 1, successes: 0, failures: 0, fallbacks: 0, [column]: 1 };
	tx.insert(receiptEngineUsage).values({ day: usageDay(now), engine, userId, ...counts })
		.onConflictDoUpdate({
			target: [receiptEngineUsage.day, receiptEngineUsage.engine, receiptEngineUsage.userId],
			set: { requests: sql`${receiptEngineUsage.requests} + 1`, [column]: sql`${receiptEngineUsage[column]} + 1` }
		}).run();
}

export type UsageTotals = { requests: number; successes: number; failures: number; fallbacks: number };

/** Requests of an engine in the calendar month of `now`. */
export function monthlyUsage(tx: Tx, engine: EngineId, now = Date.now()): UsageTotals {
	const row = tx.select({
		requests: sql<number>`coalesce(sum(${receiptEngineUsage.requests}), 0)`,
		successes: sql<number>`coalesce(sum(${receiptEngineUsage.successes}), 0)`,
		failures: sql<number>`coalesce(sum(${receiptEngineUsage.failures}), 0)`,
		fallbacks: sql<number>`coalesce(sum(${receiptEngineUsage.fallbacks}), 0)`
	}).from(receiptEngineUsage).where(and(eq(receiptEngineUsage.engine, engine), like(receiptEngineUsage.day, `${usageMonth(now)}-%`))).get();
	return { requests: Number(row?.requests ?? 0), successes: Number(row?.successes ?? 0), failures: Number(row?.failures ?? 0), fallbacks: Number(row?.fallbacks ?? 0) };
}

/** Requests of one user to an engine today. */
export function userDailyUsage(tx: Tx, engine: EngineId, userId: string, now = Date.now()): number {
	const row = tx.select({ requests: receiptEngineUsage.requests }).from(receiptEngineUsage)
		.where(and(eq(receiptEngineUsage.day, usageDay(now)), eq(receiptEngineUsage.engine, engine), eq(receiptEngineUsage.userId, userId))).get();
	return row?.requests ?? 0;
}

/** Whether the engine may take another request: the monthly and the user's daily limit. */
export function withinLimits(tx: Tx, row: EngineSettingsRow, engine: EngineId, userId: string, now = Date.now()): { ok: true } | { ok: false; reason: 'monthly_limit' | 'daily_limit' } {
	if (row.monthlyLimit !== null && monthlyUsage(tx, engine, now).requests >= row.monthlyLimit) return { ok: false, reason: 'monthly_limit' };
	if (row.userDailyLimit !== null && userDailyUsage(tx, engine, userId, now) >= row.userDailyLimit) return { ok: false, reason: 'daily_limit' };
	return { ok: true };
}

/** Usage of every engine this month, for the admin panel. */
export function usageOverview(tx: Tx, now = Date.now()): Record<EngineId, UsageTotals> {
	return Object.fromEntries(ENGINES.map(engine => [engine, monthlyUsage(tx, engine, now)])) as Record<EngineId, UsageTotals>;
}

/** Days kept in the usage table (the current and the previous month are always kept). */
export function pruneUsage(tx: Tx, now = Date.now()): void {
	const keepFrom = new Date(now);
	keepFrom.setDate(1);
	keepFrom.setMonth(keepFrom.getMonth() - 1);
	tx.delete(receiptEngineUsage).where(sql`${receiptEngineUsage.day} < ${usageDay(keepFrom.getTime())}`).run();
}

/**
 * Re-seals every stored key with a new box (master key rotation), in the caller's
 * transaction. A key that no longer opens is removed: after the rotation nothing
 * could open it anyway, and the panel asks for it again.
 */
export function resealKeys(tx: Tx, from: SecretBox, to: SecretBox): { resealed: KeyField[]; removed: KeyField[] } {
	const row = tx.select().from(receiptEngineSettings).where(eq(receiptEngineSettings.id, SETTINGS_ID)).get() as EngineSettingsRow | undefined;
	const result = { resealed: [] as KeyField[], removed: [] as KeyField[] };
	if (!row) return result;
	const update: Partial<EngineSettingsRow> = {};
	for (const field of KEY_FIELDS) {
		if (!row[field]) continue;
		try {
			update[field] = to.seal(from.open(row[field]!, keyAad(field)), keyAad(field));
			result.resealed.push(field);
		} catch (failure) {
			if (!(failure instanceof SecretUnreadable)) throw failure;
			update[field] = null;
			update[field === 'azureKey' ? 'azureKeySetAt' : 'openaiKeySetAt'] = null;
			result.removed.push(field);
		}
	}
	if (result.resealed.length || result.removed.length) tx.update(receiptEngineSettings).set(update).where(eq(receiptEngineSettings.id, SETTINGS_ID)).run();
	return result;
}

/** CPU threads of the local model chosen by an admin (app_meta); absent: the default. */
export const LOCAL_THREADS_META_KEY = 'receipt_engine_local_threads';
export const MAX_LOCAL_THREADS = 64;

export function readLocalThreads(tx: Tx): number | null {
	const row = tx.select({ value: appMeta.value }).from(appMeta).where(eq(appMeta.key, LOCAL_THREADS_META_KEY)).get() as { value: string } | undefined;
	const threads = Number(row?.value);
	return Number.isInteger(threads) && threads >= 1 && threads <= MAX_LOCAL_THREADS ? threads : null;
}

/** Set once an admin went through the first receipt reading setup (one click on the basic engine). */
export const SETUP_META_KEY = 'receipt_engine_setup_done';

export function receiptSetupPending(tx: Tx): boolean {
	return !tx.select({ key: appMeta.key }).from(appMeta).where(eq(appMeta.key, SETUP_META_KEY)).get();
}

export function confirmReceiptSetup(tx: Tx, userId: string, engine: EngineId, now = Date.now()): void {
	tx.insert(appMeta).values({ key: SETUP_META_KEY, value: String(now) }).onConflictDoNothing().run();
	audit(tx, userId, 'setup_confirmed', { engine }, now);
}
