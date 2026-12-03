import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import type { RegistryMapping } from "~/domain/products/registry-mappings.js";
import { applyPatch, capturePatch } from "~/domain/publishing/patch.js";
import { applyRegistryMappings, RegistryMappingConflictError } from "~/domain/publishing/registry-rewrite.js";
import type { SandboxRef } from "~/domain/runs/sandbox.js";
import { Redactor } from "~/telemetry/redaction.js";

/**
 * docs/specs/registry-mapping.md. The forward rewrite before the bootstrap and the reverse rewrite
 * around each capture, with Factoree's own git and perl in a local sandbox on real clones.
 */

const PRIVATE_NPM = "https://npm.acme.internal/repository/npm/";
const TARGET_NPM = "https://acme.jfrog.example/artifactory/api/npm/npm/";
const PRIVATE_NUGET = "https://nuget.acme.internal/v3/";
const TARGET_NUGET = "https://pkgs.acme-cloud.example/nuget/v3/";
const MAPPINGS: RegistryMapping[] = [
  { kind: "url", source: PRIVATE_NPM, target: TARGET_NPM },
  { kind: "url", source: PRIVATE_NUGET, target: TARGET_NUGET },
  { kind: "go", source: "git.acme.example/team", target: "https://goproxy.acme-cloud.example" },
];

const NUGET_CONFIG = `<configuration>\n  <packageSources>\n    <add key="acme" value="${PRIVATE_NUGET}index.json" />\n  </packageSources>\n</configuration>\n`;
const LOCKFILE = (entries: string[]): string =>
  `{\n  "packages": {\n${entries.map((name) => `    "node_modules/${name}": { "resolved": "${PRIVATE_NPM}${name}/-/${name}-1.0.0.tgz" }`).join(",\n")}\n  }\n}\n`;

let root: string;
let bare: string;
let baseSha: string;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" });

const commitRepository = (name: string, files: Record<string, string>): { bare: string; sha: string } => {
  const remote = join(root, `${name}.git`);
  const work = join(root, `${name}-work`);
  execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", remote]);
  execFileSync("git", ["clone", "-q", remote, work]);
  git(work, "config", "user.email", "fixture@example.test");
  git(work, "config", "user.name", "Fixture");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", "base");
  git(work, "push", "-q", "origin", "main");
  return { bare: remote, sha: git(work, "rev-parse", "HEAD").trim() };
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "factoree-registry-"));
  const repository = commitRepository("app", {
    "NuGet.config": NUGET_CONFIG,
    "package-lock.json": LOCKFILE(["left-pad"]),
    "README.md": "No registry here.\n",
    // DI-21.388. Many repositories mark their lockfiles -diff, which git grep -I reads as binary.
    ".gitattributes": "package-lock.json -diff\n",
    // A binary file that names the source keeps its bytes.
    "blob.bin": `\u0000${PRIVATE_NPM}\u0000`,
  });
  bare = repository.bare;
  baseSha = repository.sha;
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const sandboxWith = async (remote: string): Promise<{ sandbox: LocalProcessSandbox; ref: SandboxRef; path: string }> => {
  const sandbox = new LocalProcessSandbox({ rootDirectory: mkdtempSync(join(root, "sandbox-")) });
  const ref = await sandbox.create({ runId: "run-registry", tenantId: "tenant-1", productId: "product-1" });
  const path = `${ref.workspacePath}/primary`;
  execFileSync("git", ["clone", "-q", remote, path]);
  return { sandbox, ref, path };
};

const read = (path: string, file: string): string => readFileSync(join(path, file), "utf8");

describe("registry mapping rewrite (docs/specs/registry-mapping.md)", () => {
  it("points each tracked text file at the target and leaves a binary file alone", async () => {
    const { sandbox, ref, path } = await sandboxWith(bare);
    const rewrites = await applyRegistryMappings(sandbox, ref, path, baseSha, MAPPINGS);
    expect(rewrites.map((rewrite) => [rewrite.mapping.source, rewrite.files])).toEqual([
      [PRIVATE_NPM, 1],
      [PRIVATE_NUGET, 1],
    ]);
    expect(read(path, "NuGet.config")).toContain(`${TARGET_NUGET}index.json`);
    expect(read(path, "package-lock.json")).not.toContain(PRIVATE_NPM);
    expect(readFileSync(join(path, "blob.bin"), "utf8")).toContain(PRIVATE_NPM);
  });

  it("captures no file whose only change is the rewrite, and maps a new lockfile URL back", async () => {
    const work = await sandboxWith(bare);
    const dependencies = { sandbox: work.sandbox, redactor: new Redactor([]), registryMappings: MAPPINGS };
    await applyRegistryMappings(work.sandbox, work.ref, work.path, baseSha, MAPPINGS);

    const untouched = await capturePatch(dependencies, { ref: work.ref, primaryPath: work.path, baseSha });
    expect(untouched.changedFiles).toEqual([]);
    // The capture applies the forward rewrite again, so a later restore still reaches the target.
    expect(read(work.path, "NuGet.config")).toContain(TARGET_NUGET);

    // The implementer adds a package: the package manager writes the target URL it restored from.
    const added = read(work.path, "package-lock.json").replace(
      '"resolved": ',
      `"resolved": "${TARGET_NPM}is-odd/-/is-odd-3.0.1.tgz", "was": `,
    );
    writeFileSync(join(work.path, "package-lock.json"), added);
    writeFileSync(join(work.path, "tools.lock"), `${TARGET_NPM}tool/-/tool-1.0.0.tgz\n`);

    const patch = await capturePatch(dependencies, { ref: work.ref, primaryPath: work.path, baseSha });
    const text = Buffer.from(patch.patchBase64, "base64").toString("utf8");
    expect(patch.changedFiles).toEqual(["package-lock.json", "tools.lock"]);
    expect(text).toContain(`${PRIVATE_NPM}tool/-/tool-1.0.0.tgz`);
    expect(text).not.toContain(TARGET_NPM);
    expect(text).not.toContain("NuGet.config");
    expect(read(work.path, "tools.lock")).toContain(TARGET_NPM);

    // A check sprite: the base, the captured patch with its new file untracked, the same hash, then
    // the forward rewrite of the patched files before the bootstrap.
    const check = await sandboxWith(bare);
    const checkDependencies = { sandbox: check.sandbox, redactor: new Redactor([]), registryMappings: MAPPINGS };
    await applyPatch(checkDependencies, { ref: check.ref, primaryPath: check.path, baseSha, patchBase64: patch.patchBase64 });
    // The -diff lockfile travels as a binary hunk, so its text is read from the applied patch.
    expect(read(check.path, "package-lock.json")).toContain(`${PRIVATE_NPM}is-odd/-/is-odd-3.0.1.tgz`);
    expect(read(check.path, "package-lock.json")).not.toContain(TARGET_NPM);
    const recaptured = await capturePatch(checkDependencies, { ref: check.ref, primaryPath: check.path, baseSha });
    expect(recaptured.patchSha256).toBe(patch.patchSha256);
    await applyRegistryMappings(check.sandbox, check.ref, check.path, baseSha, MAPPINGS);
    expect(read(check.path, "tools.lock")).toBe(`${TARGET_NPM}tool/-/tool-1.0.0.tgz\n`);
    expect(read(check.path, "package-lock.json")).not.toContain(PRIVATE_NPM);
    const published = await capturePatch(checkDependencies, { ref: check.ref, primaryPath: check.path, baseSha });
    expect(published.patchSha256).toBe(patch.patchSha256);
    expect(published.treeSha).toBe(recaptured.treeSha);
  });

  it("refuses a mapping whose target prefix the repository holds at the base, and names the file", async () => {
    // DI-21.388. The file that holds the target is marked -diff, and a real binary that holds it does not count.
    const holding = commitRepository("holding", {
      ".gitattributes": "*.lock -diff\n",
      "a-binary.bin": `\u0000${TARGET_NUGET}\u0000`,
      "docs/mirrors.lock": `Mirror: ${TARGET_NUGET}\n`,
      "NuGet.config": NUGET_CONFIG,
    });
    const { sandbox, ref, path } = await sandboxWith(holding.bare);
    const refused = applyRegistryMappings(sandbox, ref, path, holding.sha, MAPPINGS);
    await expect(refused).rejects.toBeInstanceOf(RegistryMappingConflictError);
    await expect(refused).rejects.toThrow(`docs/mirrors.lock holds the target prefix ${TARGET_NUGET}`);
    expect(read(path, "NuGet.config")).toContain(PRIVATE_NUGET);
  });

  it("maps a source written without its closing slash, back and forth, and never another host (DI-21.401)", async () => {
    const mappings: RegistryMapping[] = [{ kind: "url", source: "https://npm.acme.internal/", target: "https://mirror.example/npm/" }];
    const npmrc = "registry=https://npm.acme.internal\n@acme:registry=https://npm.acme.internal\r\n# https://npm.acme.internal#comment\n";
    const yarnrc = 'npmRegistryServer: "https://npm.acme.internal"\nother: <https://npm.acme.internal>\n';
    const mirror = "registry=https://npm.acme.internal-mirror.example/npm/\nhttps://npm.acme.internal.example\n";
    const repository = commitRepository("bare-source", {
      // Keeps the CRLF line of .npmrc under any core.autocrlf.
      ".gitattributes": "* -text\n",
      ".npmrc": npmrc,
      ".yarnrc.yml": yarnrc,
      // The text ends at the source, with no line end.
      "registry.txt": "https://npm.acme.internal",
      "mirror.txt": mirror,
      "package-lock.json": '{ "resolved": "https://npm.acme.internal/a/-/a-1.0.0.tgz" }\n',
    });
    const work = await sandboxWith(repository.bare);
    const rewrites = await applyRegistryMappings(work.sandbox, work.ref, work.path, repository.sha, mappings);
    expect(rewrites.map((rewrite) => rewrite.files)).toEqual([4]);
    expect(read(work.path, ".npmrc")).toBe("registry=https://mirror.example/npm\n@acme:registry=https://mirror.example/npm\r\n# https://mirror.example/npm#comment\n");
    expect(read(work.path, ".yarnrc.yml")).toBe('npmRegistryServer: "https://mirror.example/npm"\nother: <https://mirror.example/npm>\n');
    expect(read(work.path, "registry.txt")).toBe("https://mirror.example/npm");
    expect(read(work.path, "package-lock.json")).toContain("https://mirror.example/npm/a/-/a-1.0.0.tgz");
    expect(read(work.path, "mirror.txt")).toBe(mirror);

    // Each file whose only change is the rewrite leaves the patch, and a new line maps back.
    const dependencies = { sandbox: work.sandbox, redactor: new Redactor([]), registryMappings: mappings };
    const untouched = await capturePatch(dependencies, { ref: work.ref, primaryPath: work.path, baseSha: repository.sha });
    expect(untouched.changedFiles).toEqual([]);
    expect(read(work.path, "registry.txt")).toBe("https://mirror.example/npm");
    writeFileSync(join(work.path, ".npmrc"), `${read(work.path, ".npmrc")}@tools:registry=https://mirror.example/npm\n`);
    const patch = await capturePatch(dependencies, { ref: work.ref, primaryPath: work.path, baseSha: repository.sha });
    const text = Buffer.from(patch.patchBase64, "base64").toString("utf8");
    expect(patch.changedFiles).toEqual([".npmrc"]);
    expect(text).toContain("+@tools:registry=https://npm.acme.internal\n");
    expect(text).not.toContain("mirror.example/npm");
  });

  it("maps a source before a comma or a closing brace, as the derived host reader cuts it, and maps it back (DI-21.401)", async () => {
    const mappings: RegistryMapping[] = [{ kind: "url", source: "https://goproxy.acme.internal/", target: "https://mirror.example/go/" }];
    const workflow = "env:\n  GOPROXY: https://goproxy.acme.internal,direct\n  OTHER: {url: https://goproxy.acme.internal}\n";
    const repository = commitRepository("comma-source", { ".github/workflows/ci.yml": workflow });
    const work = await sandboxWith(repository.bare);
    await applyRegistryMappings(work.sandbox, work.ref, work.path, repository.sha, mappings);
    expect(read(work.path, ".github/workflows/ci.yml")).toBe("env:\n  GOPROXY: https://mirror.example/go,direct\n  OTHER: {url: https://mirror.example/go}\n");
    const dependencies = { sandbox: work.sandbox, redactor: new Redactor([]), registryMappings: mappings };
    const untouched = await capturePatch(dependencies, { ref: work.ref, primaryPath: work.path, baseSha: repository.sha });
    expect(untouched.changedFiles).toEqual([]);
    expect(read(work.path, ".github/workflows/ci.yml")).toContain("GOPROXY: https://mirror.example/go,direct");
  });

  it("refuses a target that the base holds without its closing slash, and allows a longer path (DI-21.401)", async () => {
    const mappings: RegistryMapping[] = [{ kind: "url", source: "https://npm.acme.internal/", target: "https://mirror.example/npm/" }];
    const longer = commitRepository("longer-target", { "docs/hosts.md": "See https://mirror.example/npm-old/ and https://mirror.example/npmjs.\n" });
    const allowed = await sandboxWith(longer.bare);
    await expect(applyRegistryMappings(allowed.sandbox, allowed.ref, allowed.path, longer.sha, mappings)).resolves.toHaveLength(1);
    const holding = commitRepository("bare-target", { "docs/hosts.md": 'Mirror: "https://mirror.example/npm"\n' });
    const refused = await sandboxWith(holding.bare);
    await expect(applyRegistryMappings(refused.sandbox, refused.ref, refused.path, holding.sha, mappings)).rejects.toThrow(
      "docs/hosts.md holds the target prefix https://mirror.example/npm/",
    );
  });
});
