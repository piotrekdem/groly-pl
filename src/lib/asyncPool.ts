/**
 * Maps items with an async function, running at most `limit` calls at a time.
 * Results keep the input order; the first rejection rejects the whole call.
 */
export async function mapWithLimit<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await task(items[index], index);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
	return results;
}

/** Text pasted into a one-line field: line breaks become ";" (a list separator) instead of spaces. */
export function pastedLinesToSingleLine(text: string): string {
	return text.split(/\r\n?|\n/u).map(line => line.trim()).filter(Boolean).join('; ');
}
