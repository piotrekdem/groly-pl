import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { availableMemory, cgroupMemoryLimit, localModelMemory } from './memory';

const GB = 1024 ** 3;
const roots: string[] = [];
function cgroup(files: Record<string, string>): string {
	const root = mkdtempSync(path.join(tmpdir(), 'groly-cgroup-'));
	roots.push(root);
	for (const [name, value] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		writeFileSync(path.join(root, name), value);
	}
	return root;
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('memory for the local model', () => {
	it('reads the cgroup v2 limit, and "max" as no limit', () => {
		expect(cgroupMemoryLimit(cgroup({ 'memory.max': `${4 * GB}\n` }))).toBe(4 * GB);
		expect(cgroupMemoryLimit(cgroup({ 'memory.max': 'max\n' }))).toBeNull();
	});

	it('reads the cgroup v1 limit, and its huge default as no limit', () => {
		expect(cgroupMemoryLimit(cgroup({ 'memory/memory.limit_in_bytes': String(3 * GB) }))).toBe(3 * GB);
		expect(cgroupMemoryLimit(cgroup({ 'memory/memory.limit_in_bytes': '9223372036854771712' }))).toBeNull();
		expect(cgroupMemoryLimit(cgroup({}))).toBeNull();
	});

	it('takes the smaller of the container limit and the machine memory', () => {
		expect(availableMemory(cgroup({ 'memory.max': String(4 * GB) }), 16 * GB)).toBe(4 * GB);
		expect(availableMemory(cgroup({ 'memory.max': String(64 * GB) }), 16 * GB)).toBe(16 * GB);
		expect(availableMemory(cgroup({ 'memory.max': 'max' }), 8 * GB)).toBe(8 * GB);
	});

	it('says whether the model fits', () => {
		expect(localModelMemory(6 * GB, cgroup({ 'memory.max': String(3.8 * GB) }), 32 * GB)).toEqual({ availableBytes: 3.8 * GB, neededBytes: 6 * GB, enough: false });
		expect(localModelMemory(6 * GB, cgroup({}), 8 * GB).enough).toBe(true);
	});
});
