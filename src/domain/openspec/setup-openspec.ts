import { FACTOREE_SCHEMA_FILES, OPENSPEC_CONFIG_YAML, OPENSPEC_KEEP_FILES, digestOfFiles } from "./factoree-schema.js";

const OPENSPEC_CONFIG = "openspec/config.yaml";

/**
 * docs/specs/openspec.md. The OpenSpec files a setup run adds, by path. A setup the admin started
 * with "Use OpenSpec" adds the Factoree schema, and a config and the empty folders when the
 * repository has no `openspec/config.yaml`. Any setup of a repository that holds a Factoree schema
 * proposes the shipped version again. Null when the setup adds nothing.
 */
export const openSpecSetupFilesOf = async (read: (path: string) => Promise<string | null>, requested: boolean): Promise<Record<string, string> | null> => {
  const files: Record<string, string> = {};
  let present = false;
  // The reads are independent, so they go out together.
  const schema = Object.entries(FACTOREE_SCHEMA_FILES);
  const current = await Promise.all(schema.map(([path]) => read(path)));
  schema.forEach(([path, content], index) => {
    if (current[index] !== null) present = true;
    if (current[index] !== content) files[path] = content;
  });
  if (!requested && !present) return null;
  if (requested && (await read(OPENSPEC_CONFIG)) === null) {
    files[OPENSPEC_CONFIG] = OPENSPEC_CONFIG_YAML;
    for (const keep of OPENSPEC_KEEP_FILES) files[keep] = "";
  }
  return Object.keys(files).length === 0 ? null : files;
};

/** The prompt line of the files: their paths, and the digest that changes the setup input key with the content. */
export const openSpecFilesPromptOf = (files: Record<string, string>): { paths: string[]; digest: string } => ({
  paths: Object.keys(files).sort(),
  digest: digestOfFiles(files),
});

/** The content Factoree writes at one OpenSpec setup path, or null for a path it does not own. */
export const openSpecSetupContentOf = (path: string): string | null =>
  FACTOREE_SCHEMA_FILES[path] ?? (path === OPENSPEC_CONFIG ? OPENSPEC_CONFIG_YAML : (OPENSPEC_KEEP_FILES as readonly string[]).includes(path) ? "" : null);
