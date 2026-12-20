import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
	SecretBox, SecretUnreadable, initSecretBox, keyId, loadMasterKeys, maskSecret, masterKeyFromEnv, removeRotatedKeys,
	rotateMasterKey, secretBox, secretSalt, secretsDirectory, setSecretBox
} from './secretBox';

const AAD = 'receipt_engine:azure:apiKey';
const SECRET = 'sk-test-0123456789abcd';
let directory: string;
const meta = () => {
	const store = new Map<string, string>();
	return { store, get: (key: string) => store.get(key) ?? null, set: (key: string, value: string) => { store.set(key, value); } };
};

beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'groly-secrets-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); setSecretBox(null); });

describe('secret box', () => {
	const box = () => new SecretBox([randomBytes(32)], randomBytes(16));

	it('seals and opens a secret, a new IV every time, without the plain text in the envelope', () => {
		const sealed = box();
		const first = sealed.seal(SECRET, AAD);
		expect(first).toMatch(/^v1\.[A-Za-z0-9_-]{10}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
		expect(first).not.toContain(SECRET);
		expect(sealed.seal(SECRET, AAD)).not.toBe(first);
		expect(sealed.open(first, AAD)).toBe(SECRET);
		expect(SecretBox.kidOf(first)).toBe(sealed.kid);
	});

	it('refuses a secret moved to another field, changed, or sealed with another key', () => {
		const sealed = box();
		const envelope = sealed.seal(SECRET, AAD);
		expect(() => sealed.open(envelope, 'receipt_engine:openai:apiKey')).toThrow(SecretUnreadable);
		const parts = envelope.split('.');
		const flipped = Buffer.from(parts[3], 'base64url');
		flipped[0] ^= 1;
		expect(() => sealed.open([...parts.slice(0, 3), flipped.toString('base64url'), parts[4]].join('.'), AAD)).toThrow(SecretUnreadable);
		expect(() => box().open(envelope, AAD)).toThrow(expect.objectContaining({ reason: 'unknown_key' }));
		expect(() => sealed.open('v2.x.y.z.w', AAD)).toThrow(SecretUnreadable);
		expect(() => sealed.open('v1.a.b!.c.d', AAD)).toThrow(SecretUnreadable);
		// The error never carries the secret.
		try { sealed.open(envelope, 'other'); } catch (failure) { expect(String(failure)).not.toContain(SECRET); }
	});

	it('needs the same salt: a database copy with another salt opens nothing', () => {
		const master = randomBytes(32);
		const envelope = new SecretBox([master], randomBytes(16)).seal(SECRET, AAD);
		expect(() => new SecretBox([master], randomBytes(16)).open(envelope, AAD)).toThrow(SecretUnreadable);
	});

	it('masks a secret to its last four characters', () => {
		expect(maskSecret(SECRET)).toBe('••••abcd');
		expect(maskSecret('short')).toBe('••••');
		expect(maskSecret('')).toBeNull();
		expect(maskSecret(null)).toBeNull();
	});
});

describe('master key', () => {
	it('is created once with private modes, and the env key wins over the file', () => {
		const secrets = path.join(directory, 'secrets');
		const first = loadMasterKeys(secrets, undefined);
		expect(first.source).toBe('file');
		expect(statSync(secrets).mode & 0o777).toBe(0o700);
		expect(statSync(path.join(secrets, 'master.key')).mode & 0o777).toBe(0o600);
		expect(loadMasterKeys(secrets, undefined).current.equals(first.current)).toBe(true);
		const env = randomBytes(32);
		const fromEnv = loadMasterKeys(secrets, env.toString('base64'));
		expect(fromEnv).toMatchObject({ source: 'env' });
		expect(fromEnv.current.equals(env)).toBe(true);
		// The file key still opens what it sealed before the env key was set.
		expect(fromEnv.older[0].equals(first.current)).toBe(true);
		expect(() => masterKeyFromEnv('dG9vIHNob3J0')).toThrow(/32 bytes/u);
		expect(masterKeyFromEnv('  ')).toBeNull();
	});

	it('keeps the salt in the database and opens a process-wide box next to it', () => {
		const store = meta();
		const salt = secretSalt(store);
		expect(secretSalt(store).equals(salt)).toBe(true);
		const database = path.join(directory, 'groly.db');
		expect(secretsDirectory(database)).toBe(path.join(directory, 'secrets'));
		const opened = initSecretBox(database, store, undefined);
		expect(secretBox()).toBe(opened);
		expect(opened.open(opened.seal(SECRET, AAD), AAD)).toBe(SECRET);
	});

	it('rotates: re-encrypts every secret, keeps the old key until the next successful start', () => {
		const secrets = path.join(directory, 'secrets');
		const salt = randomBytes(16);
		const before = loadMasterKeys(secrets, undefined).current;
		const old = new SecretBox([before], salt);
		let stored = old.seal(SECRET, AAD);
		const rotated = rotateMasterKey(secrets, salt, (from, to) => { stored = to.seal(from.open(stored, AAD), AAD); }, undefined);
		expect(SecretBox.kidOf(stored)).toBe(rotated.kid);
		expect(rotated.kid).not.toBe(keyId(before));
		expect(readdirSync(secrets).sort()).toEqual(['master.key', `master.key.${keyId(before)}.old`]);
		const reloaded = loadMasterKeys(secrets, undefined);
		expect(new SecretBox([reloaded.current, ...reloaded.older], salt).open(stored, AAD)).toBe(SECRET);
		removeRotatedKeys(secrets);
		expect(readdirSync(secrets)).toEqual(['master.key']);
	});

	it('changes nothing when re-encryption fails, and refuses to rotate an env key', () => {
		const secrets = path.join(directory, 'secrets');
		loadMasterKeys(secrets, undefined);
		const current = readFileSync(path.join(secrets, 'master.key'), 'utf8');
		expect(() => rotateMasterKey(secrets, randomBytes(16), () => { throw new Error('database busy'); }, undefined)).toThrow('database busy');
		expect(readFileSync(path.join(secrets, 'master.key'), 'utf8')).toBe(current);
		expect(readdirSync(secrets)).toEqual(['master.key']);
		expect(() => rotateMasterKey(secrets, randomBytes(16), () => {}, randomBytes(32).toString('base64'))).toThrow('secret_key_from_env');
	});

	it('refuses a damaged key file', () => {
		const secrets = path.join(directory, 'secrets');
		loadMasterKeys(secrets, undefined);
		writeFileSync(path.join(secrets, 'master.key'), 'not a key');
		expect(() => loadMasterKeys(secrets, undefined)).toThrow(/Invalid secret key file/u);
		expect(existsSync(path.join(secrets, 'master.key'))).toBe(true);
	});
});
