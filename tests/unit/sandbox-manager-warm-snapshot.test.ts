import { RESOURCE_SAMPLER } from "~/domain/runs/sandbox-fault.js";
import { describe, expect, it } from "vitest";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { DEFAULT_PROJECT_DEFAULTS } from "~/domain/runs/project-runtime-config.js";
import type { SandboxCreateInput, SandboxRef, WarmSnapshots } from "~/domain/runs/sandbox.js";
import {
  bootstrapKeyOf,
  setBootstrapKeyOf,
  snapshotSubjectOf,
  type RetiredWarmSnapshot,
  type WarmSnapshot,
  type WarmSnapshotStore,
} from "~/domain/runs/warm-snapshot.js";
import { systemPackagesScript } from "~/domain/runs/system-packages.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { FakeSandbox } from "../support/fake-sandbox.js";

const IMAGE = `ghcr.io/alternayte/factoree-sandbox@sha256:${"a".repeat(64)}`;
const TEMPLATE = `factoree-${"a".repeat(16)}-2c-4096m`;
const HEAD = "aaaabbbbccccddddeeeeffff0000111122223333";

const CONFIG_YAML =
  "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: npm ci\n" +
  "verify:\n  commands:\n    - name: test\n      run: npm test\nsandbox:\n  allowedDomains:\n    - registry.npmjs.org\n" +
  "preview:\n  enabled: true\n  command: npm start\n  readyUrl: http://localhost:3000/\n  timeoutSeconds: 120\n";

/** docs/specs/run-speed.md. The bootstrap key of CONFIG_YAML under the Product allow list below. */
const KEY = bootstrapKeyOf({ bootstrapCommand: "npm ci", warmCommand: null, allowedDomains: ["registry.npmjs.org"] });

/** A fake on the sandbox image, with warm snapshots. It records what it saved and restored. */
class WarmFakeSandbox extends FakeSandbox {
  readonly image = IMAGE;
  readonly taken: string[] = [];
  readonly restored: string[] = [];
  readonly removed: string[] = [];
  restoreFails = false;
  /** Kiln refuses the delete of a snapshot that a live sandbox still reads. */
  removeRefused = false;
  readonly warmSnapshots: WarmSnapshots = {
    template: TEMPLATE,
    take: (ref: SandboxRef) => {
      this.calls.push("snapshot");
      const id = `snap-${this.taken.length + 1}`;
      this.taken.push(`${ref.id}:${id}`);
      return Promise.resolve(id);
    },
    restore: (input: SandboxCreateInput, snapshotId: string) => {
      this.calls.push("restore");
      if (this.restoreFails) return Promise.reject(new Error("kiln: HTTP 404: not_found"));
      this.restored.push(snapshotId);
      return Promise.resolve({ id: `warm-${input.runId}`, adapter: this.name, workspacePath: "/workspace" });
    },
    remove: (snapshotId: string) => {
      if (this.removeRefused) return Promise.resolve(false);
      this.removed.push(snapshotId);
      return Promise.resolve(true);
    },
  };

  constructor(private readonly configYaml = CONFIG_YAML, supportsDocker = false) {
    super({ enforcesNetworkPolicy: true, supportsCheckpoints: false, supportsExposedServices: true, supportsCustomImage: true, supportsDocker, bindsCredentials: true });
    this.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "cat" && last.endsWith(".factoree/config.yaml")) return { exitCode: 0, stdout: this.configYaml, stderr: "" };
      if (command.file === "cat") return { exitCode: 1, stdout: "", stderr: "no such file" };
      if (command.file === "git" && command.args.includes("rev-parse")) return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    };
  }
}

class MemoryWarmSnapshotStore implements WarmSnapshotStore {
  readonly rows = new Map<string, WarmSnapshot>();
  private key(value: { tenantId: string; adapter: string; repositoryUrl: string }): string {
    return `${value.tenantId}|${value.adapter}|${value.repositoryUrl}`;
  }
  find(key: { tenantId: string; adapter: string; repositoryUrl: string }): Promise<WarmSnapshot | null> {
    return Promise.resolve(this.rows.get(this.key(key)) ?? null);
  }
  save(snapshot: WarmSnapshot): Promise<WarmSnapshot | null> {
    const previous = this.rows.get(this.key(snapshot)) ?? null;
    this.rows.set(this.key(snapshot), snapshot);
    return Promise.resolve(previous);
  }
  forget(snapshot: WarmSnapshot): Promise<void> {
    if (this.rows.get(this.key(snapshot))?.snapshotId === snapshot.snapshotId) this.rows.delete(this.key(snapshot));
    return Promise.resolve();
  }
  readonly retired = new Map<string, RetiredWarmSnapshot>();
  retire(snapshot: RetiredWarmSnapshot): Promise<void> {
    this.retired.set(`${snapshot.adapter}|${snapshot.snapshotId}`, { ...snapshot });
    return Promise.resolve();
  }
  listRetired(limit: number): Promise<RetiredWarmSnapshot[]> {
    return Promise.resolve([...this.retired.values()].slice(0, limit));
  }
  dropRetired(snapshot: RetiredWarmSnapshot): Promise<void> {
    this.retired.delete(`${snapshot.adapter}|${snapshot.snapshotId}`);
    return Promise.resolve();
  }
}

const input = {
  runId: "run-1",
  tenantId: "tenant-1",
  productId: "project-1",
  primary: { url: "https://github.com/acme/app.git", ref: HEAD },
  references: [],
  defaults: { ...DEFAULT_PROJECT_DEFAULTS, allowedDomains: ["registry.npmjs.org"] },
  browserTools: true,
};

const stored = (bootstrapKey: string, template = TEMPLATE): WarmSnapshot => ({
  tenantId: "tenant-1",
  adapter: "fake",
  repositoryUrl: "https://github.com/acme/app.git",
  template,
  bootstrapKey,
  warmCommandExitCode: null,
  snapshotId: "snap-old",
});

const gitLines = (sandbox: FakeSandbox): string[] =>
  sandbox.commands.filter((command) => command.file === "git").map((command) => command.args.join(" "));

describe("SandboxManager warm snapshots (docs/specs/kiln-sandbox-provider.md)", () => {
  it("saves a warm snapshot of a cold work sprite after the bootstrap and before the agent policy", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    const order = sandbox.calls.filter((call) => call === "snapshot" || call === "applyNetworkPolicy" || call === "exec:sh");
    // Policy one, the system package seal, policy two, the bootstrap, the snapshot, then the agent policy.
    expect(order).toEqual(["applyNetworkPolicy", "exec:sh", "applyNetworkPolicy", "exec:sh", "snapshot", "applyNetworkPolicy"]);
    expect([...store.rows.values()]).toEqual([{ ...stored(KEY), snapshotId: "snap-1" }]);
  });

  // docs/specs/system-packages.md, DI-21.482. A patch must never run before the seal: its code could
  // call the helper and install a package of its own choice as root.
  it("installs the base's system packages and seals before the patch and the bootstrap, with the archive open only for the install", async () => {
    const sandbox = new WarmFakeSandbox(CONFIG_YAML.replace("  command: npm ci\n", "  command: npm ci\n  systemPackages: [sqlite3, jq]\n"));
    await new SandboxManager({ sandbox }).prepare(input, () => {
      sandbox.calls.push("patch");
      return Promise.resolve();
    });

    const install = systemPackagesScript(["jq", "sqlite3"]);
    const steps = sandbox.calls.filter((call) => call === "patch" || call === "exec:sh");
    const scripts = sandbox.commands.filter((command) => command.file === "sh").map((command) => command.args[command.args.length - 1] ?? "");
    expect(scripts[0]).toBe(install);
    expect(scripts.some((script) => script.endsWith("\nnpm ci"))).toBe(true);
    expect(steps.slice(0, 2)).toEqual(["exec:sh", "patch"]);
    // Only the install step reaches the Debian archive: not the bootstrap, not the agent.
    const policies = sandbox.policies.map((policy) => policy.allowedDomains);
    expect(policies.filter((domains) => domains.includes("deb.debian.org"))).toHaveLength(1);
    expect(policies[1]).toContain("deb.debian.org");
  });

  it("fails a list of system packages on a provider without the sandbox image, and seals nothing there", async () => {
    const plain = (configYaml: string): FakeSandbox => {
      const sandbox = new FakeSandbox({ enforcesNetworkPolicy: true, supportsCheckpoints: false, supportsExposedServices: true, supportsCustomImage: false, supportsDocker: false, bindsCredentials: true });
      sandbox.onExec = (command) => {
        const last = command.args[command.args.length - 1] ?? "";
        if (command.file === "cat" && last.endsWith(".factoree/config.yaml")) return { exitCode: 0, stdout: configYaml, stderr: "" };
        if (command.file === "git" && command.args.includes("rev-parse")) return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
        return { exitCode: 0, stdout: "", stderr: "" };
      };
      return sandbox;
    };
    const none = plain(CONFIG_YAML);
    await new SandboxManager({ sandbox: none }).prepare({ ...input, browserTools: false });
    expect(none.commands.some((command) => (command.args[command.args.length - 1] ?? "").includes("factoree-system-packages"))).toBe(false);

    const named = plain(CONFIG_YAML.replace("  command: npm ci\n", "  command: npm ci\n  systemPackages: [jq]\n"));
    await expect(new SandboxManager({ sandbox: named }).prepare({ ...input, browserTools: false })).rejects.toThrow(RunConfigurationError);
  });

  it("removes the snapshot a new one replaces", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    // A snapshot of another size (docs/specs/kiln-sandbox-size.md).
    await store.save(stored(KEY, `factoree-${"a".repeat(16)}-4c-4096m`));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    // Another template: the run starts cold, and its snapshot replaces the old one.
    expect(sandbox.calls).not.toContain("restore");
    expect(sandbox.removed).toEqual(["snap-old"]);
    expect([...store.retired.values()]).toEqual([]);
  });

  it("keeps a replaced snapshot that a live sandbox still reads, so the reaper removes it later", async () => {
    const sandbox = new WarmFakeSandbox();
    sandbox.removeRefused = true;
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored(KEY, `factoree-${"a".repeat(16)}-4c-4096m`));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    // No row names snap-old any more, so without the record it would stay on the provider for ever.
    expect([...store.retired.values()]).toEqual([{ tenantId: "tenant-1", adapter: "fake", snapshotId: "snap-old" }]);
  });

  it("records a snapshot that did not restore, so the reaper removes it", async () => {
    const sandbox = new WarmFakeSandbox();
    sandbox.restoreFails = true;
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored(KEY));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(store.retired.has("fake|snap-old")).toBe(true);
  });

  it("starts from the warm snapshot, moves the checkout to the run ref and runs the bootstrap again", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored(KEY));
    const prepared = await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(sandbox.restored).toEqual(["snap-old"]);
    expect(sandbox.calls).not.toContain("create");
    expect(sandbox.calls).not.toContain("snapshot");
    expect(prepared.ref.id).toBe("warm-run-1");
    const git = gitLines(sandbox);
    expect(git.some((line) => line.startsWith("clone"))).toBe(false);
    expect(git).toContain(`-C /workspace/primary fetch --no-tags origin ${HEAD}`);
    expect(git).toContain("-C /workspace/primary checkout --force --detach FETCH_HEAD");
    expect(sandbox.commands.some((command) => command.file === "sh" && command.args[1]?.includes("npm ci"))).toBe(true);
    // The image holds the browser tools, so nothing installs them, and the self-check is ready.
    // The only process it starts is the resource sampler (docs/specs/sandbox-memory-and-size.md).
    expect(sandbox.calls.filter((call) => call.startsWith("startProcess"))).toEqual([`startProcess:${RESOURCE_SAMPLER}`]);
    expect(prepared.selfCheckReady).toBe(true);
  });

  it("starts cold and takes a new snapshot when the bootstrap key changed", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored("2222222222222222222222222222222222222222"));
    const prepared = await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(sandbox.destroyed).toEqual(["warm-run-1"]);
    expect(sandbox.calls.filter((call) => call === "create")).toHaveLength(1);
    expect(prepared.ref.id).not.toBe("warm-run-1");
    expect(store.rows.get("tenant-1|fake|https://github.com/acme/app.git")?.bootstrapKey).toBe(KEY);
    expect(sandbox.removed).toEqual(["snap-old"]);
  });

  // DI-21.707. The base of a PR follow-up run is older than the default branch, so its snapshot serves
  // no other run, and nothing builds the lost one again until the next push that changes the key.
  it("keeps the snapshot of the default branch when a PR follow-up run on an old base starts cold", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored("the-key-of-the-default-branch"));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare({ ...input, pullRequestHead: HEAD });

    expect(sandbox.taken).toEqual([]);
    expect([...store.rows.values()]).toEqual([stored("the-key-of-the-default-branch")]);
  });

  it("saves the snapshot of a PR follow-up run when none serves the template, or when the run takes the new base", async () => {
    for (const [row, more] of [
      [stored(KEY, "an-old-template"), {}],
      [stored("an-old-key"), { pullRequestMerge: true }],
    ] as const) {
      const sandbox = new WarmFakeSandbox();
      const answer = sandbox.onExec;
      sandbox.onExec = (command) => (command.args.join(" ").includes("merge-tree") ? { exitCode: 0, stdout: `0\n${HEAD}\n`, stderr: "" } : (answer?.(command) ?? { exitCode: 0, stdout: "", stderr: "" }));
      const store = new MemoryWarmSnapshotStore();
      await store.save(row);
      await new SandboxManager({ sandbox, warmSnapshots: store }).prepare({ ...input, pullRequestHead: HEAD, ...more });
      expect([...store.rows.values()]).toEqual([{ ...stored(KEY), snapshotId: "snap-1" }]);
    }
  });

  it("starts cold and forgets the snapshot when the restore fails", async () => {
    const sandbox = new WarmFakeSandbox();
    sandbox.restoreFails = true;
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored(KEY));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(sandbox.calls.filter((call) => call === "create")).toHaveLength(1);
    expect(store.rows.get("tenant-1|fake|https://github.com/acme/app.git")?.snapshotId).toBe("snap-1");
  });

  it("keeps the snapshot when only a field outside the bootstrap key changed (docs/specs/run-speed.md)", async () => {
    const sandbox = new WarmFakeSandbox(CONFIG_YAML.replace("run: npm test", "run: npm run test:ci"));
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored(KEY));
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(sandbox.restored).toEqual(["snap-old"]);
    expect(sandbox.calls).not.toContain("create");
    expect(sandbox.destroyed).toEqual([]);
  });

  it("runs the warm command before the snapshot of a cold work sprite, and not in a fork", async () => {
    const yaml = CONFIG_YAML.replace("verify:", "warm:\n  command: go build ./...\nverify:");
    const key = bootstrapKeyOf({ bootstrapCommand: "npm ci", warmCommand: "go build ./...", allowedDomains: ["registry.npmjs.org"] });
    const cold = new WarmFakeSandbox(yaml);
    const store = new MemoryWarmSnapshotStore();
    await new SandboxManager({ sandbox: cold, warmSnapshots: store }).prepare(input);

    const warmCommand = cold.commands.findIndex((command) => command.file === "sh" && command.args[1]?.includes("go build ./..."));
    expect(warmCommand).toBeGreaterThan(-1);
    expect(cold.calls.filter((call) => call === "exec:sh" || call === "snapshot").slice(-2)).toEqual(["exec:sh", "snapshot"]);
    expect([...store.rows.values()][0]).toMatchObject({ bootstrapKey: key, warmCommandExitCode: null });

    const fork = new WarmFakeSandbox(yaml);
    await new SandboxManager({ sandbox: fork, warmSnapshots: store }).prepare({ ...input, runId: "run-2" });
    expect(fork.restored).toEqual(["snap-1"]);
    expect(fork.commands.some((command) => command.file === "sh" && command.args[1]?.includes("go build ./..."))).toBe(false);
  });

  it("records a failed warm command on the snapshot and still takes it", async () => {
    const yaml = CONFIG_YAML.replace("verify:", "warm:\n  command: dotnet build\nverify:");
    const sandbox = new WarmFakeSandbox(yaml);
    const base = sandbox.onExec!;
    sandbox.onExec = (command) =>
      command.file === "sh" && command.args[1]?.includes("dotnet build") ? { exitCode: 1, stdout: "", stderr: "error CS1002" } : base(command);
    const store = new MemoryWarmSnapshotStore();
    const prepared = await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

    expect(prepared.ref.id).toBeDefined();
    expect([...store.rows.values()][0]).toMatchObject({ snapshotId: "snap-1", warmCommandExitCode: 1 });
  });

  it("builds ahead: a cold sandbox, the snapshot, then the delete", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await store.save(stored("2222222222222222222222222222222222222222"));
    const manager = new SandboxManager({ sandbox, warmSnapshots: store });

    expect(await manager.hasCurrentWarmSnapshot({ tenantId: "tenant-1", repositoryUrl: input.primary.url, bootstrapKey: KEY })).toBe(false);
    const outcome = await manager.buildAhead({ ...input, runId: "build-ahead:repo-1" });

    expect(outcome).toEqual({ kind: "built", snapshotId: "snap-1", bootstrapKey: KEY });
    expect(sandbox.calls).not.toContain("restore");
    expect(sandbox.destroyed).toHaveLength(1);
    expect(sandbox.removed).toEqual(["snap-old"]);
    expect(await manager.hasCurrentWarmSnapshot({ tenantId: "tenant-1", repositoryUrl: input.primary.url, bootstrapKey: KEY })).toBe(true);
  });

  it("never saves a check sprite, which holds the patch", async () => {
    const sandbox = new WarmFakeSandbox();
    const store = new MemoryWarmSnapshotStore();
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input, () => Promise.resolve());

    expect(sandbox.calls).not.toContain("snapshot");
    expect(store.rows.size).toBe(0);
  });

  describe("a compose stack (docs/specs/repository-setup-and-services.md)", () => {
    const SERVICES_YAML =
      CONFIG_YAML + "services:\n  compose: docker-compose.yml\n  seed: ./seed.sh\n  waitTimeoutSeconds: 120\n";
    const SERVICES = { compose: "docker-compose.yml", profiles: [], seed: "./seed.sh", waitTimeoutSeconds: 120 };
    const SERVICES_KEY = bootstrapKeyOf({
      bootstrapCommand: "npm ci",
      warmCommand: null,
      allowedDomains: ["registry.npmjs.org"],
      services: SERVICES,
      docker: true,
    });
    const lines = (sandbox: FakeSandbox): string[] =>
      sandbox.commands
        .filter((command) => command.file === "docker" || command.file === "sh")
        .map((command) => [command.file, ...command.args].join(" "));

    it("starts Docker and the stack before the bootstrap, seeds after it, then saves the snapshot", async () => {
      const sandbox = new WarmFakeSandbox(SERVICES_YAML, true);
      const store = new MemoryWarmSnapshotStore();
      await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

      const run = lines(sandbox);
      const docker = run.indexOf("sh /opt/factoree/bin/factoree-docker-start");
      const up = run.findIndex((line) => line.startsWith("docker compose -f docker-compose.yml") && line.includes("up -d --wait --wait-timeout 120"));
      const bootstrap = run.findIndex((line) => line.startsWith("sh -c") && line.includes("npm ci"));
      const seed = run.indexOf("sh -c ./seed.sh");
      expect([docker, up, bootstrap, seed].every((index) => index >= 0)).toBe(true);
      expect(docker).toBeLessThan(up);
      expect(up).toBeLessThan(bootstrap);
      expect(bootstrap).toBeLessThan(seed);
      expect(sandbox.calls.indexOf("snapshot")).toBeGreaterThan(sandbox.calls.lastIndexOf("exec:sh"));
      expect([...store.rows.values()][0]?.bootstrapKey).toBe(SERVICES_KEY);
    });

    it("starts the stack again from a warm snapshot, and does not seed it twice", async () => {
      const sandbox = new WarmFakeSandbox(SERVICES_YAML, true);
      const store = new MemoryWarmSnapshotStore();
      await store.save(stored(SERVICES_KEY));
      await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(input);

      expect(sandbox.calls).toContain("restore");
      const run = lines(sandbox);
      expect(run).toContain("sh /opt/factoree/bin/factoree-docker-start");
      expect(run.some((line) => line.includes("up -d --wait"))).toBe(true);
      expect(run).not.toContain("sh -c ./seed.sh");
    });

    it("refuses a stack on a provider without Docker, and names the provider", async () => {
      const sandbox = new WarmFakeSandbox(SERVICES_YAML, false);
      await expect(new SandboxManager({ sandbox }).prepare(input)).rejects.toThrow(/sandbox provider "fake" runs no Docker/);
    });
  });
});

describe("SandboxManager set snapshots (docs/specs/change-sets.md, DI-21.135, DI-21.136)", () => {
  const API = "https://github.com/acme/api.git";
  const WEB = "https://github.com/acme/web.git";
  const setInput = {
    ...input,
    primary: { url: API, ref: HEAD },
    targets: [
      { repository: "acme/api", url: API, ref: HEAD },
      { repository: "acme/web", url: WEB, ref: HEAD },
    ],
  };
  const SET_KEY = setBootstrapKeyOf([
    { repositoryUrl: API, bootstrapKey: KEY },
    { repositoryUrl: WEB, bootstrapKey: KEY },
  ]);

  it("keeps the subject and the key of one repository", () => {
    expect(snapshotSubjectOf([API])).toBe(API);
    expect(setBootstrapKeyOf([{ repositoryUrl: API, bootstrapKey: KEY }])).toBe(KEY);
    expect(snapshotSubjectOf([WEB, API])).toBe(`${API} ${WEB}`);
  });

  it("builds one row for the set, and a run of the set restores every target from it", async () => {
    const store = new MemoryWarmSnapshotStore();
    const builder = new WarmFakeSandbox();
    const outcome = await new SandboxManager({ sandbox: builder, warmSnapshots: store }).buildAhead({ ...setInput, runId: "build-ahead:set" });

    expect(outcome).toEqual({ kind: "built", snapshotId: "snap-1", bootstrapKey: SET_KEY });
    expect([...store.rows.values()]).toEqual([
      expect.objectContaining({ repositoryUrl: `${API} ${WEB}`, repositoryUrls: [API, WEB], bootstrapKey: SET_KEY, snapshotId: "snap-1" }),
    ]);

    const requests: string[][] = [];
    const run = new WarmFakeSandbox();
    const prepared = await new SandboxManager({
      sandbox: run,
      warmSnapshots: store,
      requestSetBuildAhead: (request) => {
        requests.push(request.repositoryFullNames);
        return Promise.resolve();
      },
    }).prepare(setInput);

    expect(run.restored).toEqual(["snap-1"]);
    expect(prepared.targets.map((target) => target.checkout.path)).toEqual(["/workspace/targets/acme/api", "/workspace/targets/acme/web"]);
    const git = gitLines(run);
    expect(git.some((line) => line.startsWith("clone"))).toBe(false);
    expect(git).toContain(`-C /workspace/targets/acme/web fetch --no-tags origin ${HEAD}`);
    expect(requests).toEqual([]);
    expect(run.calls).not.toContain("snapshot");
  });

  it("restores the first target from its own snapshot, clones the others cold, and asks for the set build-ahead", async () => {
    const store = new MemoryWarmSnapshotStore();
    await store.save({ ...stored(KEY), repositoryUrl: API });
    const requests: string[][] = [];
    const sandbox = new WarmFakeSandbox();
    const prepared = await new SandboxManager({
      sandbox,
      warmSnapshots: store,
      requestSetBuildAhead: (request) => {
        requests.push(request.repositoryFullNames);
        return Promise.resolve();
      },
    }).prepare(setInput);

    expect(requests).toEqual([["acme/api", "acme/web"]]);
    expect(sandbox.restored).toEqual(["snap-old"]);
    const move = sandbox.commands.find((command) => command.file === "sh" && command.args[1]?.includes("mv --"));
    expect(move?.args.slice(2)).toEqual(["/workspace/primary", "/workspace/targets/acme/api"]);
    const git = gitLines(sandbox);
    expect(git).toContain(`-C /workspace/targets/acme/api fetch --no-tags origin ${HEAD}`);
    expect(git.filter((line) => line.startsWith("clone"))).toEqual([`clone --no-hardlinks ${WEB} /workspace/targets/acme/web`]);
    expect(prepared.targets.map((target) => target.checkout.path)).toEqual(["/workspace/targets/acme/api", "/workspace/targets/acme/web"]);
    // A run never saves a set snapshot, so it never waits for one.
    expect(sandbox.calls).not.toContain("snapshot");
    expect([...store.rows.keys()]).toEqual([`tenant-1|fake|${API}`]);
  });

  it("removes the ignored files of the moved first target before its bootstrap runs again (DI-21.144)", async () => {
    const store = new MemoryWarmSnapshotStore();
    await store.save({ ...stored(KEY), repositoryUrl: API });
    const sandbox = new WarmFakeSandbox();
    await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(setInput);

    const lines = sandbox.commands.map((command) => `${command.cwd ?? ""}|${command.file} ${command.args.join(" ")}`);
    const moved = lines.findIndex((line) => line.includes("mv --"));
    const refreshed = lines.findIndex((line) => line.includes("-C /workspace/targets/acme/api checkout --force --detach FETCH_HEAD"));
    const cleaned = lines.findIndex((line) => line.endsWith("git -C /workspace/targets/acme/api clean -ffdqX"));
    const bootstrapped = lines.findIndex((line) => line.startsWith("/workspace/targets/acme/api|sh -c") && line.includes("npm ci"));
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(refreshed).toBeGreaterThan(moved);
    expect(cleaned).toBeGreaterThan(refreshed);
    expect(bootstrapped).toBeGreaterThan(cleaned);
    // A target cloned cold holds no ignored file of another folder.
    expect(lines.some((line) => line.includes("/workspace/targets/acme/web clean -ffdqX"))).toBe(false);
  });

  it("starts the set cold when the first target's snapshot holds another bootstrap key", async () => {
    const store = new MemoryWarmSnapshotStore();
    await store.save({ ...stored("2222222222222222222222222222222222222222"), repositoryUrl: API });
    const sandbox = new WarmFakeSandbox();
    const prepared = await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(setInput);

    expect(sandbox.destroyed).toEqual(["warm-run-1"]);
    expect(prepared.ref.id).not.toBe("warm-run-1");
    expect(gitLines(sandbox).filter((line) => line.startsWith("clone"))).toHaveLength(2);
  });

  // docs/specs/system-packages.md, DI-21.482. The first target's snapshot is sealed with its own
  // names, and the sealed helper refuses any other, so the set must not use it.
  it("starts the set cold when another target names system packages the first target's snapshot did not install", async () => {
    const store = new MemoryWarmSnapshotStore();
    await store.save({ ...stored(KEY), repositoryUrl: API });
    const sandbox = new WarmFakeSandbox();
    const base = sandbox.onExec;
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "cat" && last.includes("/acme/web/") && last.endsWith(".factoree/config.yaml")) {
        return { exitCode: 0, stdout: CONFIG_YAML.replace("  command: npm ci\n", "  command: npm ci\n  systemPackages: [libpq-dev]\n"), stderr: "" };
      }
      return base!(command);
    };
    const prepared = await new SandboxManager({ sandbox, warmSnapshots: store }).prepare(setInput);

    expect(sandbox.restored).toEqual(["snap-old"]);
    expect(sandbox.destroyed).toEqual(["warm-run-1"]);
    expect(prepared.ref.id).not.toBe("warm-run-1");
  });
});
