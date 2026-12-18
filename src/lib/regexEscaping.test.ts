import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Project rule: regex literals use single backslashes (/\d/, /\p{L}/u, /\s/).
// A doubled backslash inside a literal (/\\d/) matches a literal "\" followed
// by "d" and silently breaks validation. Strings passed to new RegExp() are not
// regex literals and are not checked here; prefer String.raw for those.
const REGEX_LITERAL = /(?:^|[=(,:!&|?{};[]|\breturn|\btypeof)\s*\/(?![/*])((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/[dgimsuyv]*/g;
const DOUBLE_ESCAPED = /\\\\[dDpPsSuwWb]/;

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap(name => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === 'paraglide' ? [] : sourceFiles(path);
		return /\.(?:ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
	});
}

function findDoubleEscapedRegexLiterals(source: string): string[] {
	return [...source.matchAll(REGEX_LITERAL)].map(match => match[1]).filter(body => DOUBLE_ESCAPED.test(body));
}

describe('regex literal escaping', () => {
	it('detects double-escaped literals', () => {
		expect(findDoubleEscapedRegexLiterals(String.raw`if (!/^\\d{8,14}$/.test(code)) return;`)).toHaveLength(1);
		expect(findDoubleEscapedRegexLiterals(String.raw`const x = value.replace(/[\\u0300-\\u036f]/g, '');`)).toHaveLength(1);
		expect(findDoubleEscapedRegexLiterals(String.raw`if (!/^\d{8,14}$/.test(code)) return;`)).toHaveLength(0);
		expect(findDoubleEscapedRegexLiterals(String.raw`const r = new RegExp('\\s*' + tag);`)).toHaveLength(0);
	});

	it('finds no double-escaped regex literals in src', () => {
		const offenders = sourceFiles('src').flatMap(file =>
			findDoubleEscapedRegexLiterals(readFileSync(file, 'utf8')).map(body => `${file}: /${body}/`));
		expect(offenders).toEqual([]);
	});
});
