/** Escapes LIKE wildcards (% and _) and the escape character itself; use with ESCAPE '\'. */
export function escapeLike(value: string): string {
	return value.replace(/[\\%_]/g, char => '\\' + char);
}
