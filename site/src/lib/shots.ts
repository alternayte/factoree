import type { ImageMetadata } from "astro";

const files = import.meta.glob<{ default: ImageMetadata }>("../assets/shots/**/*.png", { eager: true });

/** The screenshot `name`. The Factoree ones come from `just docs-shots`, and the ones in live/ from a real run. */
export const shot = (name: string): ImageMetadata => {
  const file = files[`../assets/shots/${name}.png`];
  if (file === undefined) throw new Error(`The screenshot "${name}" does not exist in site/src/assets/shots. Run: just docs-shots`);
  return file.default;
};
