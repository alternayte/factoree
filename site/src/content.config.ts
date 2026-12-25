import { defineCollection } from "astro:content";
import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";
import { z } from "astro/zod";
import preview from "../../ui/src/generated/preview-features.json";

const previewSlugs = Object.keys(preview);

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({
      extend: z.object({
        // The release that added the feature of the page. The page title shows it.
        since: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
        // The spec slugs of the feature. The title shows "Preview" while one of them is in the
        // generated preview list. A slug that leaves the list needs no edit here.
        specs: z.array(z.string()).optional(),
        // Written by `npm run gen`. The page has no edit link.
        generated: z.boolean().optional(),
      }),
    }),
  }),
};

export { previewSlugs };
