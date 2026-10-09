// @ts-check
/**
 * Where the project lives on GitHub. The repository's name is not settled
 * yet, so it is spelled out here and nowhere else in docs/: the site's base
 * path, the GitHub and raw-file links, the image name and every internal
 * link derive from these two values. Pages write the placeholders below
 * instead, e.g. `[Privacy](@BASE@/guides/privacy/)`.
 */
export const GITHUB_OWNER = 'petrleocompel';
export const GITHUB_REPO = 'jolt-relay';

export const SITE = `https://${GITHUB_OWNER}.github.io`;
export const BASE = `/${GITHUB_REPO}`;
export const REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;

/** Placeholder → value. Longest first, so no placeholder is a prefix of another's match. */
export const PLACEHOLDERS = {
	'@REPO_URL@': REPO_URL,
	'@RAW_URL@': `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main`,
	'@DOCS_URL@': `${SITE}${BASE}`,
	'@IMAGE@': `ghcr.io/${GITHUB_OWNER}/${GITHUB_REPO}`,
	'@REPO_SLUG@': `${GITHUB_OWNER}/${GITHUB_REPO}`,
	'@REPO_NAME@': GITHUB_REPO,
	'@BASE@': BASE,
};

const PATTERN = new RegExp(Object.keys(PLACEHOLDERS).join('|'), 'g');

/** Replaces every placeholder in a string. */
export function fillPlaceholders(/** @type {string} */ text) {
	return text.replace(PATTERN, (match) => PLACEHOLDERS[/** @type {keyof typeof PLACEHOLDERS} */ (match)]);
}

/** The same for every string anywhere inside a value, e.g. a page's frontmatter. */
export function fillPlaceholdersDeep(/** @type {unknown} */ value) {
	if (typeof value === 'string') return fillPlaceholders(value);
	if (Array.isArray(value)) return value.map(fillPlaceholdersDeep);
	if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillPlaceholdersDeep(v)]));
	}
	return value;
}
