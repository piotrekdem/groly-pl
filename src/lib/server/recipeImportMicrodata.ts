type HtmlAttributes = Record<string, string>;

type HtmlNode = {
	tag: string;
	attributes: HtmlAttributes;
	children: Array<HtmlNode | string>;
};

const VOID_ELEMENTS = new Set([
	'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
	'meta', 'param', 'source', 'track', 'wbr'
]);

const BLOCK_ELEMENTS = new Set([
	'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figcaption',
	'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
	'header', 'li', 'main', 'ol', 'p', 'section', 'table', 'tr', 'ul'
]);

const NAMED_ENTITIES: Record<string, string> = {
	amp: '&', apos: "'", gt: '>', lt: '<', nbsp: '\u00a0', quot: '"',
	copy: '\u00a9', reg: '\u00ae', ndash: '\u2013', mdash: '\u2014',
	hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d',
	ldquo: '\u201c', euro: '\u20ac'
};

function decodeHtmlEntities(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);?/gi, (entity, reference: string) => {
		if (reference[0] === '#') {
			const hex = reference[1]?.toLowerCase() === 'x';
			const codePoint = Number.parseInt(reference.slice(hex ? 2 : 1), hex ? 16 : 10);
			if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return '\ufffd';
			try { return String.fromCodePoint(codePoint); } catch { return '\ufffd'; }
		}
		return NAMED_ENTITIES[reference.toLowerCase()] ?? entity;
	});
}

function findTagEnd(html: string, start: number): number {
	let quote = '';
	for (let index = start; index < html.length; index += 1) {
		const character = html[index];
		if (quote) {
			if (character === quote) quote = '';
		} else if (character === '"' || character === "'") quote = character;
		else if (character === '>') return index;
	}
	return html.length - 1;
}

function parseAttributes(source: string): HtmlAttributes {
	const attributes: HtmlAttributes = {};
	const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
	for (const match of source.matchAll(pattern)) {
		const name = match[1].toLowerCase();
		if (!(name in attributes)) attributes[name] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '');
	}
	return attributes;
}

function parseHtmlTree(html: string): HtmlNode {
	const root: HtmlNode = { tag: '#root', attributes: {}, children: [] };
	const stack: HtmlNode[] = [root];
	let cursor = 0;

	while (cursor < html.length) {
		const open = html.indexOf('<', cursor);
		if (open < 0) {
			stack[stack.length - 1].children.push(decodeHtmlEntities(html.slice(cursor)));
			break;
		}
		if (open > cursor) stack[stack.length - 1].children.push(decodeHtmlEntities(html.slice(cursor, open)));

		if (html.startsWith('<!--', open)) {
			const end = html.indexOf('-->', open + 4);
			cursor = end < 0 ? html.length : end + 3;
			continue;
		}
		if (/^<!|^<\?/.test(html.slice(open, open + 2))) {
			cursor = findTagEnd(html, open + 2) + 1;
			continue;
		}

		const end = findTagEnd(html, open + 1);
		const rawTag = html.slice(open + 1, end);
		const closing = /^\s*\//.test(rawTag);
		const tagMatch = rawTag.match(/^\s*\/?\s*([a-z][a-z0-9:-]*)/i);
		if (!tagMatch) {
			stack[stack.length - 1].children.push('<');
			cursor = open + 1;
			continue;
		}
		const tag = tagMatch[1].toLowerCase();

		if (closing) {
			for (let index = stack.length - 1; index > 0; index -= 1) {
				if (stack[index].tag === tag) { stack.length = index; break; }
			}
			cursor = end + 1;
			continue;
		}

		const attributes = parseAttributes(rawTag.slice(tagMatch[0].length));
		const node: HtmlNode = { tag, attributes, children: [] };
		stack[stack.length - 1].children.push(node);
		const selfClosing = /\/\s*$/.test(rawTag) || VOID_ELEMENTS.has(tag);
		cursor = end + 1;

		if (!selfClosing) {
			if (tag === 'script' || tag === 'style') {
				const closePattern = new RegExp('</' + tag + '\\s*>', 'ig');
				closePattern.lastIndex = cursor;
				const closeMatch = closePattern.exec(html);
				const rawText = html.slice(cursor, closeMatch?.index ?? html.length);
				if (rawText) node.children.push(rawText);
				cursor = closeMatch ? closePattern.lastIndex : html.length;
			} else stack.push(node);
		}
	}
	return root;
}

function textContent(node: HtmlNode): string {
	let result = '';
	for (const child of node.children) {
		if (typeof child === 'string') { result += child; continue; }
		if (child.tag === 'br') { result += '\n'; continue; }
		result += textContent(child);
		// Preserve boundaries between adjacent inline spans (e.g. ingredient name + amount).
		result += BLOCK_ELEMENTS.has(child.tag) ? '\n' : ' ';
	}
	return result.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
}

function isRecipeItemType(value: string | undefined): boolean {
	return Boolean(value?.split(/\s+/).some((type) => /(?:^|\/|#)Recipe$/i.test(type)));
}

function itemTypeName(value: string | undefined): string | null {
	if (!value) return null;
	const type = value.split(/\s+/).find((entry) => /(?:^|\/|#)[A-Za-z]+$/i.test(entry));
	return type?.split(/[\/#]/).pop() ?? null;
}

function itemScopeValue(scope: HtmlNode): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	const visit = (node: HtmlNode) => {
		for (const child of node.children) {
			if (typeof child === 'string') continue;
			const properties = child.attributes.itemprop?.trim().split(/\s+/).filter(Boolean) ?? [];
			if (child.attributes.itemscope !== undefined) {
				if (properties.length) {
					const value = itemScopeValue(child);
					for (const property of properties) addProperty(result, property, value);
				}
				continue;
			}
			if (properties.length) {
				const tag = child.tag;
				const attribute = tag === 'meta' ? 'content'
					: ['audio', 'embed', 'iframe', 'img', 'source', 'track', 'video'].includes(tag) ? 'src'
						: ['a', 'area', 'link'].includes(tag) ? 'href'
							: ['data', 'meter'].includes(tag) ? 'value'
								: tag === 'time' ? 'datetime' : null;
				const value = attribute && child.attributes[attribute] !== undefined
					? child.attributes[attribute] : textContent(child);
				for (const property of properties) addProperty(result, property, value);
			}
			visit(child);
		}
	};
	visit(scope);
	const type = itemTypeName(scope.attributes.itemtype);
	if (type) result['@type'] = type;
	return result;
}

function addProperty(target: Record<string, unknown>, key: string, value: unknown): void {
	if (!(key in target)) target[key] = value;
	else if (Array.isArray(target[key])) (target[key] as unknown[]).push(value);
	else target[key] = [target[key], value];
}

/** Extracts Schema.org Recipe items from HTML Microdata using generic HTML item rules. */
export function findRecipeInMicrodata(html: string): Record<string, unknown> | null {
	if (!html || !/itemscope/i.test(html) || !/itemtype/i.test(html)) return null;
	const tree = parseHtmlTree(html);
	const visit = (node: HtmlNode): Record<string, unknown> | null => {
		for (const child of node.children) {
			if (typeof child === 'string') continue;
			if (child.attributes.itemscope !== undefined && isRecipeItemType(child.attributes.itemtype)) {
				const recipe = itemScopeValue(child);
				if (typeof recipe.name === 'string' && recipe.name.trim()) return recipe;
			}
			const found = visit(child);
			if (found) return found;
		}
		return null;
	};
	return visit(tree);
}
