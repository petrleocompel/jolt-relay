// @ts-check
import { fillPlaceholders } from '../../repo.config.mjs';

/**
 * A Sätteri mdast plugin that fills the repository placeholders from
 * repo.config.mjs into a page's body: link, image and definition URLs, text,
 * inline code, code blocks and raw HTML. Frontmatter is filled by the
 * content schema in src/content.config.ts. Sätteri does not let a plugin
 * rewrite MDX component attributes, so .mdx pages import the values from
 * repo.config.mjs instead.
 */

/** @param {any} node @param {any} ctx @param {string} key */
function fill(node, ctx, key) {
	const value = node[key];
	if (typeof value !== 'string') return;
	const filled = fillPlaceholders(value);
	if (filled !== value) ctx.setProperty(node, key, filled);
}

export const repoPlaceholders = {
	name: 'repo-placeholders',
	/** @param {any} node @param {any} ctx */
	link: (node, ctx) => fill(node, ctx, 'url'),
	/** @param {any} node @param {any} ctx */
	image: (node, ctx) => fill(node, ctx, 'url'),
	/** @param {any} node @param {any} ctx */
	definition: (node, ctx) => fill(node, ctx, 'url'),
	/** @param {any} node @param {any} ctx */
	text: (node, ctx) => fill(node, ctx, 'value'),
	/** @param {any} node @param {any} ctx */
	inlineCode: (node, ctx) => fill(node, ctx, 'value'),
	/** @param {any} node @param {any} ctx */
	code: (node, ctx) => fill(node, ctx, 'value'),
	/** @param {any} node @param {any} ctx */
	html: (node, ctx) => fill(node, ctx, 'value'),
};
