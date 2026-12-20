import { describe, expect, it } from 'vitest';
import { ChatStream, ItemCounter } from './chatStream';

const event = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

describe('streamed answers', () => {
	it('counts the item objects closed in the items array, piece by piece', () => {
		const json = JSON.stringify({ storeName: 'A {not} [this]', meta: { items: [{ x: 1 }] }, items: [{ name: 'X "}"', tags: [{ a: 1 }] }, { name: 'Y' }, { name: 'Z' }], total: 3 });
		const counter = new ItemCounter();
		const counts: number[] = [];
		for (const piece of ('```json\n' + json).match(/[\s\S]{1,3}/gu)!) counts.push(counter.push(piece));
		expect(counts.at(-1)).toBe(3);
		expect(counts).toEqual([...counts].sort((a, b) => a - b));
	});

	it('reads server-sent events split anywhere, with the token count and the end', () => {
		const updates: number[] = [];
		const stream = new ChatStream(state => updates.push(state.itemsSoFar));
		const body = [event('{"items":[{"name":"ź'), event('le"},'), event('{"name":"b"}'), event(']}'),
			`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { predicted_n: 9 } })}\n\n`, 'data: [DONE]\n\n'].join('');
		const bytes = new TextEncoder().encode(body);
		// Cut inside a multi-byte letter and inside lines.
		for (let index = 0; index < bytes.length; index += 7) stream.push(bytes.slice(index, index + 7));
		const state = stream.finish();
		expect(state).toMatchObject({ text: '{"items":[{"name":"źle"},{"name":"b"}]}', itemsSoFar: 2, tokens: 9, done: true, finishReason: 'stop', error: null });
		expect(updates).toEqual([0, 1, 2, 2]);
	});

	it('keeps an error event and a cut-off answer apart', () => {
		const stream = new ChatStream();
		stream.push(new TextEncoder().encode(`data: ${JSON.stringify({ error: { code: 500, message: 'failed to allocate buffer', type: 'server_error' } })}\n\n`));
		expect(stream.finish().error).toBe('server_error');
		const cut = new ChatStream();
		cut.push(new TextEncoder().encode(event('{"items":[{"name":"a"}') + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`));
		expect(cut.finish()).toMatchObject({ finishReason: 'length', itemsSoFar: 1 });
	});
});
