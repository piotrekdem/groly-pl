// Recipe pages without recipe markup (no JSON-LD, no microdata): blogs and older
// sites, and HTML files saved by the person. The visible text is read with the
// same tag-stripping as e-receipts (scripts, styles and frames removed, nothing
// loaded or run), list items are kept as list items, and the sections are found
// by their headings in four languages (see #lib/recipeTextImport).
import { htmlToTextLines, decodeEntities as decodeHtmlEntities } from './emailReceipt';
import { parseRecipeText, type TextRecipe } from '#lib/recipeTextImport';

const attribute = (tag: string, name: string) => tag.match(new RegExp(String.raw`\b${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`, 'iu'))?.slice(1).find(value => value !== undefined) ?? null;

/** Title of the page: og:title, then the first <h1>, then <title>. */
export function pageTitle(html: string): string | null {
	for (const tag of html.match(/<meta\b[^>]*>/giu) ?? []) {
		if (/^(?:og:title|twitter:title)$/iu.test(attribute(tag, 'property') ?? attribute(tag, 'name') ?? '')) {
			const content = attribute(tag, 'content');
			if (content?.trim()) return decodeHtmlEntities(content).replace(/\s+/gu, ' ').trim();
		}
	}
	const heading = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/iu)?.[1] ?? html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu)?.[1];
	const text = heading ? decodeHtmlEntities(heading.replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim() : '';
	return text || null;
}

/** A recipe read from the visible text of a page; null when it has no ingredients or steps section. */
export function parseRecipeFromPageText(html: string): TextRecipe | null {
	const title = pageTitle(html);
	const body = html.match(/<body\b[^>]*>([\s\S]*)<\/body\s*>/iu)?.[1] ?? html;
	// Skip navigation, menus and footers; keep list items as "• item".
	const content = body
		.replace(/<(nav|footer|aside|form)\b[\s\S]*?<\/\1\s*>/giu, ' ')
		.replace(/<li\b[^>]*>/giu, '\n• ');
	const lines = htmlToTextLines(content);
	// The page title repeats as the first heading: start after it.
	const start = title ? lines.findIndex(line => line.replace(/\s+/gu, ' ').trim() === title) : -1;
	return parseRecipeText(lines.slice(start + 1).join('\n'), { title });
}
