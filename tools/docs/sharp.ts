// sharp is a dependency of the docs site and not of Factoree, so the tool loads it from there and
// names the part that it uses.
import { createRequire } from "node:module";

interface Sharp {
  extract(region: { left: number; top: number; width: number; height: number }): Sharp;
  png(options: { palette: boolean; colours?: number; compressionLevel: number; effort: number; dither: number }): Sharp;
  toBuffer(): Promise<Buffer>;
}

export const loadSharp = (): ((input: Buffer) => Sharp) => createRequire(new URL("../../site/package.json", import.meta.url))("sharp") as (input: Buffer) => Sharp;
