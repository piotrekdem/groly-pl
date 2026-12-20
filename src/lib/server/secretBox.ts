// Encryption of stored secrets (API keys of receipt engines) with AES-256-GCM.
//
// The master key is 32 random bytes in <data directory>/secrets/master.key, created on
// the first start (directory 0700, file 0600, written atomically). GROLY_SECRET_KEY
// (base64, 32 bytes) replaces the file for those who keep it outside the volume. The
// key that encrypts is derived per use with HKDF-SHA256 from the master key and a
// random salt kept in the database, so a copy of the database alone opens nothing,
// and the file alone opens nothing either.
//
// Envelope: v1.<kid>.<iv>.<ciphertext>.<tag> (base64url). The additional data names
// the place of the secret ("receipt_engine:azure:apiKey"), so a ciphertext cannot be
// moved to another field. Secret values never reach logs, errors or API answers:
// callers show maskSecret() only.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync, chmodSync } from 'node:fs';
import path from 'node:path';

const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MASTER_FILE = 'master.key';
/** app_meta key of the HKDF salt. */
export const SECRET_SALT_KEY = 'secret_box_salt';

/** A secret that cannot be opened: unknown key id, wrong key, damaged or moved ciphertext. */
export class SecretUnreadable extends Error {
	constructor(public reason: 'unknown_key' | 'damaged') {
		super(`secret_unreadable:${reason}`);
		this.name = 'SecretUnreadable';
	}
}

const b64 = (bytes: Buffer) => bytes.toString('base64url');
const unb64 = (text: string) => {
	if (!/^[A-Za-z0-9_-]*$/u.test(text)) throw new SecretUnreadable('damaged');
	return Buffer.from(text, 'base64url');
};

/** Short identifier of a master key, stored in every envelope (never the key itself). */
export function keyId(master: Buffer): string {
	return b64(createHash('sha256').update('groly-secret-key-id\0').update(master).digest()).slice(0, 10);
}

/** "••••abcd": the last four characters of a secret, or only dots for a short one. */
export function maskSecret(secret: string | null | undefined): string | null {
	if (!secret) return null;
	return secret.length >= 12 ? `••••${secret.slice(-4)}` : '••••';
}

export class SecretBox {
	readonly kid: string;
	private readonly keys: Map<string, Buffer>;

	/** `masters`: the current master key first, then older ones still accepted for opening. */
	constructor(masters: Buffer[], private readonly salt: Buffer) {
		if (!masters.length || masters.some(key => key.length !== KEY_BYTES)) throw new Error('secret_box_invalid_key');
		if (salt.length < 16) throw new Error('secret_box_invalid_salt');
		this.keys = new Map(masters.map(key => [keyId(key), key]));
		this.kid = keyId(masters[0]);
	}

	private derived(kid: string, purpose: string): Buffer {
		const master = this.keys.get(kid);
		if (!master) throw new SecretUnreadable('unknown_key');
		return Buffer.from(hkdfSync('sha256', master, this.salt, `groly/${purpose}/v1`, KEY_BYTES));
	}

	/** Encrypts `plain` for the place named by `aad`, with the current master key. */
	seal(plain: string, aad: string, purpose = 'receipt-engine-credentials'): string {
		const iv = randomBytes(IV_BYTES);
		const cipher = createCipheriv('aes-256-gcm', this.derived(this.kid, purpose), iv);
		cipher.setAAD(Buffer.from(aad, 'utf8'));
		const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
		return [VERSION, this.kid, b64(iv), b64(body), b64(cipher.getAuthTag())].join('.');
	}

	/** Opens an envelope sealed for `aad`; throws SecretUnreadable otherwise. */
	open(envelope: string, aad: string, purpose = 'receipt-engine-credentials'): string {
		const parts = envelope.split('.');
		if (parts.length !== 5 || parts[0] !== VERSION) throw new SecretUnreadable('damaged');
		const [, kid, ivText, bodyText, tagText] = parts;
		const iv = unb64(ivText), body = unb64(bodyText), tag = unb64(tagText);
		if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretUnreadable('damaged');
		const decipher = createDecipheriv('aes-256-gcm', this.derived(kid, purpose), iv);
		decipher.setAAD(Buffer.from(aad, 'utf8'));
		decipher.setAuthTag(tag);
		try {
			return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
		} catch {
			throw new SecretUnreadable('damaged');
		}
	}

	/** Key id an envelope was sealed with, or null when it is no envelope. */
	static kidOf(envelope: string): string | null {
		const parts = envelope.split('.');
		return parts.length === 5 && parts[0] === VERSION ? parts[1] : null;
	}
}

/** The master key given by GROLY_SECRET_KEY, or null; a malformed value stops the start. */
export function masterKeyFromEnv(value: string | undefined): Buffer | null {
	if (value === undefined || value.trim() === '') return null;
	const key = Buffer.from(value.trim(), 'base64');
	if (key.length !== KEY_BYTES) throw new Error('GROLY_SECRET_KEY must be 32 bytes in base64');
	return key;
}

/** Writes a file atomically: temporary file with mode 0600, fsync, rename. */
function writeKeyFile(file: string, key: Buffer): void {
	const temporary = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
	const handle = openSync(temporary, 'wx', 0o600);
	try {
		writeSync(handle, key.toString('base64') + '\n');
		fsyncSync(handle);
	} finally {
		closeSync(handle);
	}
	renameSync(temporary, file);
}

function readKeyFile(file: string): Buffer {
	const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
	if (key.length !== KEY_BYTES) throw new Error(`Invalid secret key file: ${path.basename(file)}`);
	return key;
}

/** The secrets directory next to the database (mode 0700). */
export function secretsDirectory(databasePath: string): string {
	return path.join(path.dirname(path.resolve(databasePath)), 'secrets');
}

export type MasterKeys = { current: Buffer; older: Buffer[]; source: 'env' | 'file' };

/**
 * The master keys: GROLY_SECRET_KEY when set, otherwise master.key in `directory`,
 * created on the first call. Keys kept from a rotation (master.key.<kid>.old) still
 * open what they sealed until the next successful start removes them.
 */
export function loadMasterKeys(directory: string, envValue: string | undefined = process.env.GROLY_SECRET_KEY): MasterKeys {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	try { chmodSync(directory, 0o700); } catch { /* a read-only mount keeps its mode */ }
	const older = readdirSync(directory).filter(name => /^master\.key\.[A-Za-z0-9_-]+\.old$/u.test(name)).sort().map(name => readKeyFile(path.join(directory, name)));
	const fromEnv = masterKeyFromEnv(envValue);
	if (fromEnv) {
		const file = path.join(directory, MASTER_FILE);
		return { current: fromEnv, older: existsSync(file) ? [readKeyFile(file), ...older] : older, source: 'env' };
	}
	const file = path.join(directory, MASTER_FILE);
	if (!existsSync(file)) writeKeyFile(file, randomBytes(KEY_BYTES));
	return { current: readKeyFile(file), older, source: 'file' };
}

/** Removes keys kept from a finished rotation; called after a successful start. */
export function removeRotatedKeys(directory: string): void {
	if (!existsSync(directory)) return;
	for (const name of readdirSync(directory)) if (/^master\.key\.[A-Za-z0-9_-]+\.old$/u.test(name)) rmSync(path.join(directory, name), { force: true });
}

type MetaStore = { get(key: string): string | null; set(key: string, value: string): void };

/** The HKDF salt kept in the database, created once. */
export function secretSalt(meta: MetaStore): Buffer {
	const stored = meta.get(SECRET_SALT_KEY);
	if (stored) return Buffer.from(stored, 'base64');
	const salt = randomBytes(16);
	meta.set(SECRET_SALT_KEY, salt.toString('base64'));
	return salt;
}

/**
 * New master key: written as master.key.next, `reencrypt` opens every stored secret
 * with the old box and seals it with the new one (in one database transaction), then
 * the old file becomes master.key.<kid>.old and the new one master.key. When
 * `reencrypt` throws, nothing changes. Not possible while GROLY_SECRET_KEY is set.
 */
export function rotateMasterKey(directory: string, salt: Buffer, reencrypt: (from: SecretBox, to: SecretBox) => void, envValue: string | undefined = process.env.GROLY_SECRET_KEY): SecretBox {
	if (masterKeyFromEnv(envValue)) throw new Error('secret_key_from_env');
	const keys = loadMasterKeys(directory, envValue);
	const from = new SecretBox([keys.current, ...keys.older], salt);
	const next = randomBytes(KEY_BYTES);
	const to = new SecretBox([next, keys.current, ...keys.older], salt);
	const pending = path.join(directory, `${MASTER_FILE}.next`);
	writeKeyFile(pending, next);
	try {
		reencrypt(from, to);
	} catch (failure) {
		rmSync(pending, { force: true });
		throw failure;
	}
	writeKeyFile(path.join(directory, `${MASTER_FILE}.${keyId(keys.current)}.old`), keys.current);
	renameSync(pending, path.join(directory, MASTER_FILE));
	return to;
}

let active: SecretBox | null = null;

/** Opens the process-wide box (startup); `meta` reads and writes app_meta. */
export function initSecretBox(databasePath: string, meta: MetaStore, envValue: string | undefined = process.env.GROLY_SECRET_KEY): SecretBox {
	const keys = loadMasterKeys(secretsDirectory(databasePath), envValue);
	active = new SecretBox([keys.current, ...keys.older], secretSalt(meta));
	return active;
}

/** The box opened at startup; null before (callers then treat secrets as unreadable). */
export function secretBox(): SecretBox | null {
	return active;
}

/** Replaces the process-wide box (rotation, tests). */
export function setSecretBox(box: SecretBox | null): void {
	active = box;
}
