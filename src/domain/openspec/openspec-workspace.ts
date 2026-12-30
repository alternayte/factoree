import { createHash } from "node:crypto";
import type { CommandResult, Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { trustedGit } from "~/domain/publishing/trusted-git.js";
import { FACTOREE_SCHEMA_DIGEST, FACTOREE_SCHEMA_DIRECTORY, digestOfFiles } from "./factoree-schema.js";
import {
  mergeDeltaFiles,
  mergeDesignFiles,
  parseDeltaFile,
  parseDesignFile,
  renderChange,
  type DeltaFile,
  type DesignFile,
  type OpenSpecChange,
  type RenderedChange,
} from "./spec-change.js";

/** The node binary of the sandbox image. Root-owned, so no agent replaces it. */
const NODE = "/usr/local/bin/node";
/** docs/specs/openspec.md. The pinned OpenSpec CLI of the sandbox image (sandbox/Dockerfile). */
const OPENSPEC_CLI = "/opt/factoree/lib/node_modules/@fission-ai/openspec/bin/openspec.js";
const BASE_ENVIRONMENT: Record<string, string> = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/tmp",
  OPENSPEC_TELEMETRY: "0",
  DO_NOT_TRACK: "1",
  NO_COLOR: "1",
  CI: "1",
};

/** The most bytes of one spec file Factoree reads. A larger file counts in the digest but is not read. */
const MAX_FILE_BYTES = 256 * 1024;

/**
 * Reads `openspec/` of one repository in one call: the file digest, the Factoree schema files, the
 * main specs, the config, and the delta files of the archived changes the caller names. It follows
 * no symbolic link. Each link counts in the digest by its target.
 */
const STATE_SCRIPT = String.raw`
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const root = process.argv[1], wanted = new Set(JSON.parse(process.argv[2] || "[]"));
const base = path.join(root, "openspec");
const out = { present: false, digest: "", schema: {}, specs: {}, config: null, archives: {}, designs: {}, archiveFolders: [] };
let stat = null;
try { stat = fs.lstatSync(base); } catch {}
if (stat === null || !stat.isDirectory()) { process.stdout.write(JSON.stringify(out)); process.exit(0); }
out.present = true;
const hash = crypto.createHash("sha256");
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (entry.isSymbolicLink()) { hash.update(rel + "\0link\0" + fs.readlinkSync(full) + "\0"); continue; }
    if (entry.isDirectory()) { walk(full); continue; }
    if (!entry.isFile()) continue;
    const content = fs.readFileSync(full);
    hash.update(rel + "\0" + crypto.createHash("sha256").update(content).digest("hex") + "\0");
    files.push([rel, content]);
  }
};
walk(base);
out.digest = hash.digest("hex");
const text = (content) => (content.length > ${String(MAX_FILE_BYTES)} ? null : content.toString("utf8"));
const archive = /^openspec\/changes\/archive\/([^/]+)\/specs\/(.+)\/spec\.md$/;
const folders = new Set();
for (const [rel] of files) { const m = /^openspec\/changes\/archive\/([^/]+)\//.exec(rel); if (m !== null) folders.add(m[1]); }
out.archiveFolders = [...folders].sort();
for (const [rel, content] of files) {
  if (rel.startsWith("${FACTOREE_SCHEMA_DIRECTORY}/")) out.schema[rel] = content.toString("utf8");
  else if (/^openspec\/specs\/.+\/spec\.md$/.test(rel)) { const value = text(content); if (value !== null) out.specs[rel.slice(15, -8)] = value; }
  else if (rel === "openspec/config.yaml") out.config = text(content);
  else {
    const design = /^openspec\/changes\/archive\/([^/]+)\/design\.md$/.exec(rel);
    if (design !== null && wanted.has(design[1])) { const value = text(content); if (value !== null) out.designs[design[1]] = value; }
    const match = archive.exec(rel);
    if (match !== null && wanted.has(match[1])) {
      const value = text(content);
      if (value !== null) (out.archives[match[1]] = out.archives[match[1]] || {})[match[2]] = value;
    }
  }
}
process.stdout.write(JSON.stringify(out));
`;

/** docs/specs/openspec.md. What a run reads of `openspec/` in one repository. */
export interface OpenSpecState {
  /** True when the repository has an `openspec/` folder at its root. */
  present: boolean;
  /** The Factoree schema: missing, the shipped version, or a changed copy. */
  schema: "missing" | "matches" | "changed";
  /** The main spec of each capability, by capability path. */
  specs: Map<string, string>;
  /** The text of `openspec/config.yaml`, or null. */
  config: string | null;
  /** The SHA-256 of every file under `openspec/`. */
  treeDigest: string;
  /** The delta files of each archived change folder the caller asked for, by folder and capability. */
  archives: Map<string, Map<string, string>>;
  /** docs/specs/openspec-design-record.md. The `design.md` of each archived folder the caller asked for. */
  designs: Map<string, string>;
  /** The name of every folder under `openspec/changes/archive/`. */
  archiveFolders: string[];
}

/** docs/specs/openspec.md. How a run treats the OpenSpec folder of one repository. */
export type OpenSpecMode = "none" | "read" | "write";

export const modeOf = (state: OpenSpecState): OpenSpecMode => (!state.present ? "none" : state.schema === "matches" ? "write" : "read");

export class OpenSpecWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OpenSpecWorkspaceError";
  }
}

const fail = (what: string, result: CommandResult): never => {
  throw new OpenSpecWorkspaceError(`${what} failed with exit code ${String(result.exitCode)}: ${(result.stderr || result.stdout).trim().slice(0, 2000)}`);
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const stringRecord = (value: unknown): Record<string, string> => {
  const record: Record<string, string> = {};
  if (!isRecord(value)) return record;
  for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") record[key] = entry;
  return record;
};

/** Reads the OpenSpec state of the repository at `repositoryPath`, with the delta files of the archived folders `archiveFolders` names. */
export const readOpenSpecState = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, archiveFolders: readonly string[] = []): Promise<OpenSpecState> => {
  const result = await sandbox.exec(ref, {
    file: NODE,
    args: ["-e", STATE_SCRIPT, repositoryPath, JSON.stringify(archiveFolders)],
    cwd: "/",
    env: BASE_ENVIRONMENT,
    isolated: true,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) fail("Reading openspec/", result);
  let json: unknown;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    throw new OpenSpecWorkspaceError("Reading openspec/ gave no JSON.");
  }
  if (!isRecord(json)) throw new OpenSpecWorkspaceError("Reading openspec/ gave no JSON object.");
  const schemaFiles = stringRecord(json.schema);
  const archives = new Map<string, Map<string, string>>();
  if (isRecord(json.archives)) {
    for (const [folder, files] of Object.entries(json.archives)) archives.set(folder, new Map(Object.entries(stringRecord(files))));
  }
  return {
    present: json.present === true,
    schema: Object.keys(schemaFiles).length === 0 ? "missing" : digestOfFiles(schemaFiles) === FACTOREE_SCHEMA_DIGEST ? "matches" : "changed",
    specs: new Map(Object.entries(stringRecord(json.specs))),
    config: typeof json.config === "string" ? json.config : null,
    treeDigest: typeof json.digest === "string" ? json.digest : "",
    archives,
    designs: new Map(Object.entries(stringRecord(json.designs))),
    archiveFolders: Array.isArray(json.archiveFolders) ? json.archiveFolders.filter((folder): folder is string => typeof folder === "string") : [],
  };
};

/** Runs the OpenSpec CLI in a fresh home, so no global config or store of the sandbox reaches it. */
const openspec = (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, args: string[]): Promise<CommandResult> =>
  sandbox.exec(ref, {
    file: "/bin/sh",
    args: [
      "-c",
      'home="$(mktemp -d)" && HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache" "$0" "$@"; code=$?; rm -rf "$home"; exit $code',
      NODE,
      OPENSPEC_CLI,
      ...args,
    ],
    cwd: repositoryPath,
    env: BASE_ENVIRONMENT,
    isolated: true,
    timeoutMs: 120_000,
  });

const shell = (sandbox: Sandbox, ref: SandboxRef, cwd: string, script: string, args: string[] = []): Promise<CommandResult> =>
  sandbox.exec(ref, { file: "/bin/sh", args: ["-c", script, "sh", ...args], cwd, env: BASE_ENVIRONMENT, isolated: true, timeoutMs: 120_000 });

/** The change folder an archive wrote, as `YYYY-MM-DD-<name>`. */
const archivedAsOf = (stdout: string): string | null => {
  try {
    const json: unknown = JSON.parse(stdout);
    if (isRecord(json) && isRecord(json.archive) && typeof json.archive.archivedAs === "string") return json.archive.archivedAs;
  } catch {
    return null;
  }
  return null;
};

const SPEC_FILE = /^openspec\/specs\/.+\/spec\.md$/;

/** The paths under the archive and the main specs that HEAD holds, which is the base. */
const pathsAtHead = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string): Promise<Set<string>> => {
  const tracked = await trustedGit(sandbox, ref, ["-C", repositoryPath, "ls-tree", "-d", "--name-only", "HEAD", "openspec/changes/archive/", "openspec/specs"]);
  if (tracked.exitCode !== 0) fail("Listing openspec/ at HEAD", tracked);
  return new Set(tracked.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== ""));
};

/** Puts the main specs back to the base. */
const resetSpecs = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, atHead: ReadonlySet<string>): Promise<void> => {
  const removed = await shell(sandbox, ref, repositoryPath, "rm -rf openspec/specs");
  if (removed.exitCode !== 0) fail("Clearing openspec/specs", removed);
  if (!atHead.has("openspec/specs")) return;
  const checkout = await trustedGit(sandbox, ref, ["-C", repositoryPath, "checkout", "HEAD", "--", "openspec/specs"]);
  if (checkout.exitCode !== 0) fail("Restoring openspec/specs at HEAD", checkout);
};

/** Archives the change `name` into the main specs, as the folder `wanted`. */
const archiveAs = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, name: string, wanted: string): Promise<void> => {
  const result = await openspec(sandbox, ref, repositoryPath, ["archive", name, "-y", "--json"]);
  if (result.exitCode !== 0) fail(`openspec archive ${name}`, result);
  const archivedAs = archivedAsOf(result.stdout);
  if (archivedAs === null) throw new OpenSpecWorkspaceError(`openspec archive ${name} named no archive folder.`);
  if (archivedAs === wanted) return;
  // Every capture of the run holds the same folder name, so the patch hash reproduces.
  const move = await shell(sandbox, ref, repositoryPath, 'test ! -e "$2" && mv "$1" "$2"', [`openspec/changes/archive/${archivedAs}`, `openspec/changes/archive/${wanted}`]);
  if (move.exitCode !== 0) fail("Naming the archive folder", move);
};

/**
 * DI-21.739. Resolves the conflicts of the main specs in a merge of a pull request into a new base,
 * and answers the files that still conflict. No agent may change `openspec/`, and two pull requests
 * that add to one spec always conflict there. The main specs go back to the base, and the archived
 * change of the pull request archives into them again. A repository where Factoree writes no OpenSpec
 * change keeps its conflicts for the implementer.
 */
export const resolveSpecConflicts = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, files: readonly string[]): Promise<string[]> => {
  if (!files.some((file) => SPEC_FILE.test(file))) return [...files];
  const state = await readOpenSpecState(sandbox, ref, repositoryPath);
  if (modeOf(state) !== "write") return [...files];
  const atHead = await pathsAtHead(sandbox, ref, repositoryPath);
  const own = state.archiveFolders.filter((folder) => !atHead.has(`openspec/changes/archive/${folder}`)).sort();
  if (own.length === 0) return [...files];
  await resetSpecs(sandbox, ref, repositoryPath, atHead);
  for (const folder of own) {
    // An archive folder is `YYYY-MM-DD-<name>`.
    const name = folder.slice(11);
    const open = await shell(sandbox, ref, repositoryPath, 'test ! -e "$2" && mv "$1" "$2"', [`openspec/changes/archive/${folder}`, `openspec/changes/${name}`]);
    if (open.exitCode !== 0) fail(`Opening the archived change ${folder}`, open);
    await archiveAs(sandbox, ref, repositoryPath, name, folder);
  }
  return files.filter((file) => !SPEC_FILE.test(file));
};

/** One prepared render of a change in the work sprite, which `restore` undoes. */
export interface PreparedRender {
  rendered: RenderedChange;
  /** Archives the rendered change into `openspec/specs/`, under the frozen archive date. */
  archive: () => Promise<void>;
  /** Puts `openspec/` back as it was before the render. */
  restore: () => Promise<void>;
}

/**
 * docs/specs/openspec.md. Writes the change of a run into the work sprite. It first refuses an
 * `openspec/` the implementer changed. A PR follow-up run merges the earlier change of its pull
 * request: the archived folder of the same name leaves, and the main specs go back to the base,
 * so one pull request holds one archive entry.
 */
export const renderInWorkSprite = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  repositoryPath: string,
  change: OpenSpecChange,
): Promise<PreparedRender | { edited: true }> => {
  // A fixed path per repository: a capture that stopped between the render and the restore left its
  // copy here, and the next capture puts it back first. A copy that is not the original fails the
  // digest check below, so no planted file passes.
  const backupFile = `/tmp/factoree-openspec-${createHash("sha256").update(repositoryPath).digest("hex").slice(0, 16)}.tar`;
  const restore = async (): Promise<void> => {
    const result = await shell(sandbox, ref, repositoryPath, 'rm -rf openspec && tar -xf "$1" && rm -f "$1"', [backupFile]);
    if (result.exitCode !== 0) fail("Restoring openspec/", result);
    await trustedGit(sandbox, ref, ["-C", repositoryPath, "reset", "-q", "--", "openspec"]);
  };
  const leftover = await shell(sandbox, ref, repositoryPath, 'test -f "$1"', [backupFile]);
  if (leftover.exitCode === 0) await restore();

  const first = await readOpenSpecState(sandbox, ref, repositoryPath);
  if (first.treeDigest !== change.treeDigest) return { edited: true };

  const backup = await shell(sandbox, ref, repositoryPath, 'rm -f "$1" && tar -cf "$1" openspec', [backupFile]);
  if (backup.exitCode !== 0) fail("Saving openspec/", backup);

  try {
    const trackedPaths = await pathsAtHead(sandbox, ref, repositoryPath);
    // An archived folder that HEAD does not hold came from the pull request, and only Factoree
    // writes openspec/ there: it is the earlier change of this pull request, whatever its name.
    const untracked = first.archiveFolders.filter((folder) => !trackedPaths.has(`openspec/changes/archive/${folder}`));
    const state = untracked.length === 0 ? first : await readOpenSpecState(sandbox, ref, repositoryPath, untracked);
    const earlier = new Map<string, DeltaFile>();
    for (const folder of [...untracked].sort()) {
      for (const [capability, text] of state.archives.get(folder) ?? []) {
        const previous = earlier.get(capability);
        const file = parseDeltaFile(text);
        earlier.set(capability, previous === undefined ? file : mergeDeltaFiles(previous, file));
      }
    }
    let earlierDesign: DesignFile | null = null;
    for (const folder of [...untracked].sort()) {
      const text = state.designs.get(folder);
      if (text === undefined) continue;
      const file = parseDesignFile(text);
      earlierDesign = earlierDesign === null ? file : mergeDesignFiles(earlierDesign, file);
    }
    const leaving = untracked.map((folder) => `openspec/changes/archive/${folder}`);
    // A run of the same work item after a merged one: the archive keeps both, under distinct names.
    const taken = (name: string) => first.archiveFolders.some((folder) => trackedPaths.has(`openspec/changes/archive/${folder}`) && folder.slice(11) === name);
    let name = change.name;
    for (let suffix = 2; taken(name); suffix += 1) name = `${change.name}-${String(suffix)}`;
    const rendered = renderChange(change, earlier, earlierDesign);
    const folder = `openspec/changes/${name}`;
    const reset = await shell(
      sandbox,
      ref,
      repositoryPath,
      'rm -rf "$1" && shift && for dir in "$@"; do rm -rf "$dir"; done',
      [folder, ...leaving],
    );
    if (reset.exitCode !== 0) fail("Clearing the earlier change", reset);
    if (untracked.length > 0) {
      // The main specs go back to the base, and the merged change archives into them again.
      await resetSpecs(sandbox, ref, repositoryPath, trackedPaths);
    }
    const directories = [...new Set(Object.keys(rendered.files).map((path) => `${folder}/${path}`.split("/").slice(0, -1).join("/")))];
    const mkdir = await shell(sandbox, ref, repositoryPath, 'for dir in "$@"; do mkdir -p "$dir" || exit 1; done', directories);
    if (mkdir.exitCode !== 0) fail("Creating the change folder", mkdir);
    for (const [path, content] of Object.entries(rendered.files)) await sandbox.writeFile(ref, `${repositoryPath}/${folder}/${path}`, content);

    const validate = await openspec(sandbox, ref, repositoryPath, ["validate", name, "--type", "change", "--strict", "--json", "--no-interactive"]);
    if (validate.exitCode !== 0) fail(`openspec validate ${name}`, validate);

    const archive = (): Promise<void> => archiveAs(sandbox, ref, repositoryPath, name, `${change.archiveDate}-${name}`);
    return { rendered, archive, restore };
  } catch (error) {
    await restore().catch(() => undefined);
    throw error;
  }
};

/**
 * docs/specs/openspec.md. The check sprite validates each main spec the archive wrote. A capability
 * the change retired has no spec left to validate.
 */
export const validateInCheckSprite = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, capabilities: string[]): Promise<void> => {
  const state = await readOpenSpecState(sandbox, ref, repositoryPath);
  for (const capability of capabilities) {
    if (!state.specs.has(capability)) continue;
    const result = await openspec(sandbox, ref, repositoryPath, ["validate", capability, "--type", "spec", "--strict", "--json", "--no-interactive"]);
    if (result.exitCode !== 0) fail(`openspec validate ${capability}`, result);
  }
};

/** The UTC date of a timestamp as `YYYY-MM-DD`. */
export const archiveDateOf = (at: Date): string => at.toISOString().slice(0, 10);
