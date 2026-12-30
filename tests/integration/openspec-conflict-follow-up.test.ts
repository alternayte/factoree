import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { FACTOREE_SCHEMA_FILES } from "~/domain/openspec/factoree-schema.js";
import { DEFAULT_PROJECT_DEFAULTS } from "~/domain/runs/project-runtime-config.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import type { Command, CommandResult, SandboxRef } from "~/domain/runs/sandbox.js";

/** Stands in for `openspec archive <name> -y --json`, which only the sandbox image holds: it adds the ADDED requirements to the main spec. */
const ARCHIVE = `
const fs = require("fs"), name = process.argv[3], change = "openspec/changes/" + name;
for (const capability of fs.readdirSync(change + "/specs")) {
  const added = fs.readFileSync(change + "/specs/" + capability + "/spec.md", "utf8").replace("## ADDED Requirements", "");
  fs.appendFileSync("openspec/specs/" + capability + "/spec.md", added);
}
fs.renameSync(change, "openspec/changes/archive/2099-01-01-" + name);
process.stdout.write(JSON.stringify({ archive: { archivedAs: "2099-01-01-" + name } }));
`;

const requirement = (name: string): string =>
  `\n### Requirement: ${name}\nThe about page SHALL show the ${name} line.\n\n#### Scenario: The page shows the ${name} line\n- **GIVEN** the user opens the about page\n- **THEN** the page shows the ${name} line\n`;
const SPEC = "openspec/specs/about-page/spec.md";
const BASE_SPEC = `# about-page Specification\n\n## Purpose\nThe about page tells a visitor who runs the service and how to reach them.\n\n## Requirements\n${requirement("support")}`;
const changeOf = (folder: string, name: string): Record<string, string> => ({
  [`openspec/changes/archive/${folder}/proposal.md`]: `# ${name}\n`,
  [`openspec/changes/archive/${folder}/specs/about-page/spec.md`]: `## ADDED Requirements\n${requirement(name)}`,
  [SPEC]: `${BASE_SPEC}${requirement(name)}`,
});

let root: string;
let archiveScript: string;

/** Runs the commands of the sandbox image with what this machine holds. */
class ImageSandbox extends LocalProcessSandbox {
  override exec(ref: SandboxRef, command: Command): Promise<CommandResult> {
    const swap = (value: string): string => (value === "/usr/local/bin/node" ? process.execPath : value.endsWith("/bin/openspec.js") ? archiveScript : value);
    return super.exec(ref, { ...command, file: swap(command.file), args: command.args.map(swap) });
  }
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=fixture@factoree.test", "-c", "user.name=fixture", ...args], { cwd, encoding: "utf8" });

const commit = (cwd: string, files: Record<string, string>, message: string): string => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), text);
  }
  git(cwd, "add", "-A");
  git(cwd, "commit", "-q", "-m", message);
  return git(cwd, "rev-parse", "HEAD").trim();
};

/** Two pull requests from one base each add a requirement to the same spec, and the other one merged first. */
const prepare = async (schema: Readonly<Record<string, string>>) => {
  const origin = mkdtempSync(join(root, "origin-"));
  git(root, "init", "-q", "--initial-branch=main", origin);
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  const config = "version: 1\nidentity:\n  product: fixture-product\n  linear:\n    teamKey: FIX\nverify:\n  commands:\n    - name: check\n      run: \"true\"\n";
  const start = commit(origin, { ".factoree/config.yaml": config, "app.txt": "app\n", "openspec/changes/archive/.gitkeep": "", [SPEC]: BASE_SPEC, ...schema }, "base");
  git(origin, "checkout", "-q", "-b", "factoree/pr");
  const headSha = commit(origin, { "app.txt": "sales\n", ...changeOf("2026-12-30-fac-1-sales", "sales") }, "pr");
  git(origin, "checkout", "-q", "main");
  const baseSha = commit(origin, { "app.txt": "press\n", ...changeOf("2026-12-30-fac-2-press", "press") }, "other pr");
  expect(start).not.toBe(baseSha);
  const manager = new SandboxManager({ sandbox: new ImageSandbox({ rootDirectory: mkdtempSync(join(root, "sandboxes-")) }), allowUnenforcedNetwork: true });
  const prepared = await manager.prepare({
    runId: "run-conflict",
    tenantId: "tenant-1",
    productId: "product-1",
    primary: { url: origin, ref: baseSha },
    references: [],
    defaults: DEFAULT_PROJECT_DEFAULTS,
    pullRequestHead: headSha,
    pullRequestMerge: true,
  });
  return { manager, prepared, path: prepared.checkout.primary.path };
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "factoree-openspec-conflict-"));
  archiveScript = join(root, "openspec-archive.cjs");
  writeFileSync(archiveScript, ARCHIVE);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** DI-21.739. Live on alternayte/c-dash#91: no agent may change openspec/, so the run could never resolve this conflict. */
describe("a conflict follow-up of two changes to one OpenSpec spec", () => {
  it("resolves the spec before the agent starts, and leaves it the other conflicts", async () => {
    const { manager, prepared, path } = await prepare(FACTOREE_SCHEMA_FILES);
    try {
      const spec = readFileSync(join(path, SPEC), "utf8");
      expect(spec.match(/^### Requirement: .+$/gm)).toEqual(["### Requirement: support", "### Requirement: press", "### Requirement: sales"]);
      expect(spec).not.toContain("<<<<<<<");
      expect(existsSync(join(path, "openspec/changes/archive/2026-12-30-fac-1-sales/proposal.md"))).toBe(true);
      expect(prepared.mergeConflicts.map((conflict) => conflict.files)).toEqual([["app.txt"]]);
    } finally {
      await manager.release(prepared);
    }
  });

  it("leaves the spec to the implementer where Factoree does not write openspec/", async () => {
    const { manager, prepared, path } = await prepare({});
    try {
      expect(readFileSync(join(path, SPEC), "utf8")).toContain("<<<<<<<");
      expect(prepared.mergeConflicts.map((conflict) => conflict.files)).toEqual([["app.txt", SPEC]]);
    } finally {
      await manager.release(prepared);
    }
  });
});
