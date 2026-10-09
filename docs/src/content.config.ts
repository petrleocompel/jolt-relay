import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { fillPlaceholdersDeep } from '../repo.config.mjs';

// Frontmatter can carry the repository placeholders too (hero links, for
// one), and Starlight reads it from here, not from the rendered page.
const schema: ReturnType<typeof docsSchema> = (context) =>
	docsSchema()(context).transform((data) => fillPlaceholdersDeep(data) as typeof data);

export const collections = {
	docs: defineCollection({ loader: docsLoader(), schema }),
};
