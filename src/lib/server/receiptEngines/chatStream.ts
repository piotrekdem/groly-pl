// A streamed answer of an OpenAI-compatible chat API (server-sent events:
// "data: {chunk}" lines, "data: [DONE]" at the end), read as it comes so that a
// slow local model can show its progress: tokens written so far and how many item
// objects of the receipt JSON are already complete.

/**
 * Counts the objects closed inside the top-level "items" array of a JSON text that
 * is still being written. Text before the first "{" (a code fence) is skipped.
 */
export class ItemCounter {
	count = 0;
	private stack: Array<{ type: '{' | '['; items: boolean }> = [];
	private inString = false;
	private escape = false;
	private current = '';
	private lastString: string | null = null;
	private key: string | null = null;

	push(text: string): number {
		for (const char of text) {
			if (this.inString) {
				if (this.escape) { this.escape = false; if (this.current.length < 16) this.current += char; continue; }
				if (char === '\\') { this.escape = true; continue; }
				if (char === '"') { this.inString = false; this.lastString = this.current; continue; }
				if (this.current.length < 16) this.current += char;
				continue;
			}
			if (char === '"') {
				if (!this.stack.length) continue;
				this.inString = true;
				this.current = '';
				continue;
			}
			if (char === ':') { this.key = this.lastString; this.lastString = null; continue; }
			if (char === ',') { this.key = null; this.lastString = null; continue; }
			if (char === '{' || char === '[') {
				const parent = this.stack[this.stack.length - 1];
				const items = char === '[' && this.stack.length === 1 && parent?.type === '{' && this.key === 'items';
				this.stack.push({ type: char, items });
				this.key = null;
				this.lastString = null;
				continue;
			}
			if (char === '}' || char === ']') {
				const closed = this.stack.pop();
				const parent = this.stack[this.stack.length - 1];
				if (closed?.type === '{' && char === '}' && parent?.items) this.count++;
				this.key = null;
				this.lastString = null;
			}
		}
		return this.count;
	}
}

export type StreamState = { text: string; tokens: number; itemsSoFar: number; done: boolean; finishReason: string | null; error: string | null };

/** Parses the event stream chunk by chunk; `onUpdate` runs after every piece of content. */
export class ChatStream {
	readonly state: StreamState = { text: '', tokens: 0, itemsSoFar: 0, done: false, finishReason: null, error: null };
	private decoder = new TextDecoder();
	private buffer = '';
	private items = new ItemCounter();

	constructor(private readonly onUpdate: (state: StreamState) => void = () => {}) {}

	push(chunk: Uint8Array): void {
		this.buffer += this.decoder.decode(chunk, { stream: true });
		let end: number;
		while ((end = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, end).replace(/\r$/u, '');
			this.buffer = this.buffer.slice(end + 1);
			this.line(line);
		}
	}

	/** The rest of the stream, when it ended without a line break. */
	finish(): StreamState {
		this.buffer += this.decoder.decode();
		if (this.buffer.trim()) this.line(this.buffer);
		this.buffer = '';
		return this.state;
	}

	private line(line: string): void {
		if (!line.startsWith('data:')) return;
		const payload = line.slice(5).trim();
		if (!payload) return;
		if (payload === '[DONE]') { this.state.done = true; return; }
		let event: { choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>; error?: unknown; timings?: { predicted_n?: unknown }; usage?: { completion_tokens?: unknown } };
		try { event = JSON.parse(payload); } catch { return; }
		if (event.error) {
			const error = event.error as { type?: unknown; code?: unknown; message?: unknown };
			this.state.error = typeof error.type === 'string' ? error.type : typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code) : 'error';
			return;
		}
		const choice = event.choices?.[0];
		const content = choice?.delta?.content;
		if (typeof choice?.finish_reason === 'string') this.state.finishReason = choice.finish_reason;
		// The server's own count, when it sends one, is more exact than one per chunk.
		const counted = event.usage?.completion_tokens ?? event.timings?.predicted_n;
		if (typeof content === 'string' && content) {
			this.state.text += content;
			this.state.tokens++;
			this.state.itemsSoFar = this.items.push(content);
		}
		if (typeof counted === 'number' && Number.isInteger(counted) && counted >= this.state.tokens) this.state.tokens = counted;
		if (typeof content === 'string' && content) this.onUpdate(this.state);
	}
}
