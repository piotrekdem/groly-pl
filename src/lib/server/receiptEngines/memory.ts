// Memory the local model may use. In Docker the container limit counts, not the
// host RAM: cgroup v2 `memory.max`, cgroup v1 `memory.limit_in_bytes`. The smaller
// of the limit and the machine's memory wins; "max" or a huge v1 value means no limit.
import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import path from 'node:path';

/** Above this a cgroup v1 limit means "unlimited" (the kernel writes a page-aligned 2^63). */
const V1_UNLIMITED = 2 ** 60;

function readLimit(file: string): number | null {
	try {
		const text = readFileSync(file, 'utf8').trim();
		if (!text || text === 'max') return null;
		const value = Number(text);
		return Number.isFinite(value) && value > 0 && value < V1_UNLIMITED ? value : null;
	} catch {
		return null;
	}
}

/** The memory limit of this container (bytes), or null when there is none. */
export function cgroupMemoryLimit(root = '/sys/fs/cgroup'): number | null {
	return readLimit(path.join(root, 'memory.max')) ?? readLimit(path.join(root, 'memory', 'memory.limit_in_bytes'));
}

/** min(machine memory, container limit), in bytes. */
export function availableMemory(root = '/sys/fs/cgroup', machine = totalmem()): number {
	const limit = cgroupMemoryLimit(root);
	return limit === null ? machine : Math.min(limit, machine);
}

/** Memory the default vision model needs with llama-server and the app (about 6 GB). */
export const LOCAL_MODEL_MIN_BYTES = 6 * 1024 ** 3;

export type MemoryCheck = { availableBytes: number; neededBytes: number; enough: boolean };

export function localModelMemory(neededBytes = LOCAL_MODEL_MIN_BYTES, root?: string, machine?: number): MemoryCheck {
	const availableBytes = availableMemory(root, machine);
	return { availableBytes, neededBytes, enough: availableBytes >= neededBytes };
}
