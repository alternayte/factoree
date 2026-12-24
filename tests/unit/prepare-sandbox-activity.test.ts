import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSandboxActivities, type ProviderFailover, type SandboxActivityDependencies } from "~/activities/sandbox.activities.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { SandboxCreateError } from "~/domain/runs/sandbox.js";
import { SandboxProviderDownError } from "~/domain/runs/sandbox-slot-error.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { SpriteReaper } from "~/domain/runs/sprite-reaper.js";
import { DEFAULT_PROJECT_DEFAULTS } from "~/domain/runs/project-runtime-config.js";
import type { SupersededSandbox } from "~/domain/runs/run-repository.js";
import { metrics } from "~/telemetry/metrics.js";
import { Redactor } from "~/telemetry/redaction.js";
import { createLogger } from "~/telemetry/logger.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { GitHubAppAuthError } from "~/adapters/github/app-token-provider.js";
import { AgentRunnerRegistry } from "~/domain/runs/agent-runner.js";
import type { AgentRunner } from "~/domain/runs/agent-runner.js";
import type { RunSkill, RunSkillStore } from "~/domain/runs/run-skill.js";
import {
  resolutionIdOf,
  sha256Hex,
  SKILL_REGISTRY_KEY_SECRET,
  SkillRegistryError,
  type SkillRegistry,
  type SkillResolution,
} from "~/domain/runs/skill-registry.js";

const stubRunner = (name: string): AgentRunner => ({
  name,
  run: () => Promise.reject(new Error("not used")),
  resume: () => Promise.reject(new Error("not used")),
  cancel: () => Promise.resolve(),
});

const HEAD = "aaaabbbbccccddddeeeeffff0000111122223333";

const DEFAULT_CONFIG_YAML = "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nverify:\n  commands:\n    - name: test\n      run: npm test\n";
const BOOTSTRAP_CONFIG_YAML =
  "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: npm ci\nverify:\n  commands:\n    - name: test\n      run: npm test\n";

interface Scripted {
  matcher: RegExp;
  result: Partial<{ exitCode: number; stdout: string; stderr: string }>;
}

/**
 * Builds a `FakeSandbox` that serves `yaml` for `.factoree/config.yaml`, a fixed commit SHA for
 * `git rev-parse HEAD`, and every other command as a success, unless `overrides` matches first.
 */
const sandboxWithConfig = (yaml: string, overrides: Scripted[] = []): FakeSandbox => {
  const sandbox = new FakeSandbox();
  sandbox.onExec = (command) => {
    const last = command.args[command.args.length - 1] ?? "";
    if (command.file === "cat" && last.endsWith(".factoree/config.yaml")) {
      return { exitCode: 0, stdout: yaml, stderr: "" };
    }
    if (command.file === "cat") return { exitCode: 1, stdout: "", stderr: "no such file" };
    const line = [command.file, ...command.args].join(" ");
    const scripted = overrides.find((entry) => entry.matcher.test(line));
    if (scripted !== undefined) {
      return { exitCode: 0, stdout: "", stderr: "", ...scripted.result };
    }
    if (command.file === "git" && command.args.includes("rev-parse")) {
      return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  return sandbox;
};

const supersededCount = async (): Promise<number> => {
  const metric = await metrics.sandboxesDestroyed.get();
  const sample = metric.values.find(
    (value) => value.labels.adapter === "fake" && value.labels.reason === "SUPERSEDED",
  );
  return sample?.value ?? 0;
};

const build = (
  superseded: SupersededSandbox,
  secretValues: Record<string, string> = {},
  sandbox: FakeSandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML),
  runners: AgentRunnerRegistry = new AgentRunnerRegistry([stubRunner("opencode"), stubRunner("claude")]),
  tokens: { tokenForInstallation: (id: string, scope?: Record<string, string>) => Promise<string> } = {
    tokenForInstallation: () => Promise.reject(new Error("no installation configured in this fixture")),
  },
  failover?: ProviderFailover,
  products?: SandboxActivityDependencies["products"],
  extra: Partial<SandboxActivityDependencies> = {},
) => {
  const runs = {
    setSandbox: vi.fn().mockResolvedValue(superseded),
    clearSandbox: vi.fn().mockResolvedValue(undefined),
    extendSandboxRetention: vi.fn().mockResolvedValue(true),
    findById: vi.fn().mockResolvedValue(null),
    listExpiredSandboxes: vi.fn().mockResolvedValue([]),
    createIfAbsent: vi.fn(),
    adoptWaiting: vi.fn(),
    findByAgentSession: vi.fn(),
    updateStatus: vi.fn(),
    // The real store throws when the write reaches no row. The fake must not be more permissive.
    setContextContractVersion: vi.fn().mockRejectedValue(
      new Error('no Run "run-1" of tenant "tenant-1" received the Context Contract version'),
    ),
    // The real store throws when the write reaches no row. The fake must not be more permissive.
    setValidationContractVersion: vi.fn().mockRejectedValue(
      new Error('no Run "run-1" of tenant "tenant-1" received the Validation Contract version'),
    ),
    // The real store throws when the write reaches no row. The fake must not be more permissive.
    setAutonomyLevel: vi.fn().mockRejectedValue(
      new Error('no Run "run-1" of tenant "tenant-1" received the autonomy level'),
    ),
    // The real store throws when the write reaches no row. The fake must not be more permissive.
    setPublication: vi.fn().mockRejectedValue(
      new Error('no Run "run-1" of tenant "tenant-1" received the publication facts'),
    ),
    clearPublication: vi.fn().mockResolvedValue(undefined),
    setProofPack: vi.fn().mockRejectedValue(
      new Error('no Run "run-1" of tenant "tenant-1" received the Proof Pack facts'),
    ),
    createRunTarget: vi.fn().mockResolvedValue({ id: "target-1" }),
    updateRunTarget: vi.fn().mockResolvedValue(undefined),
    listRunTargets: vi.fn().mockResolvedValue([]),
    recordTargetEdges: vi.fn().mockResolvedValue(undefined),
    setConfigSha: vi.fn().mockResolvedValue(undefined),
    setPullRequestPreview: vi.fn().mockResolvedValue(null),
    appendDecision: vi.fn().mockResolvedValue(undefined),
    countByProduct: vi.fn().mockResolvedValue(0),
    recordLastPatch: vi.fn().mockResolvedValue(undefined),
    lastPatch: vi.fn().mockResolvedValue(null),
    lastPatches: vi.fn().mockResolvedValue([]),
    setDeliveredContext: vi.fn().mockResolvedValue(undefined),
    setIssueState: vi.fn().mockResolvedValue(undefined),
    closePullRequest: vi.fn().mockResolvedValue(null),
    setSandboxProvider: vi.fn().mockResolvedValue(undefined),
    findIdByWorkflowId: vi.fn().mockResolvedValue(null),
  };
  const redactor = new Redactor();
  const activities = createSandboxActivities({
    sandboxManager: new SandboxManager({ sandbox }),
    sandbox,
    runs,
    reaper: new SpriteReaper({ sandboxes: { fake: sandbox }, runs }),
    secrets: new MemorySecretStore(secretValues),
    redactor,
    runners,
    logger: createLogger({ level: "error", redactor, sink: () => undefined }),
    tokens,
    ...(failover === undefined ? {} : { failover }),
    ...(products === undefined ? {} : { products }),
    ...extra,
  });
  return { activities, sandbox, runs, redactor };
};

const input = {
  runId: "run-1",
  tenantId: "tenant-1",
  productId: "project-1",
  primary: { url: "https://github.com/acme/app.git", ref: "main" },
  references: [],
  defaults: DEFAULT_PROJECT_DEFAULTS,
  environment: {},
  organizationSkills: null,
  githubInstallationId: "",
};

describe("the prepareSandbox activity", () => {
  it("destroys the sandbox the write superseded and counts the deletion", async () => {
    const { activities, sandbox } = build({ spriteId: "sprite-old", adapter: "fake" });
    const before = await supersededCount();
    await activities.prepareSandbox(input);
    expect(sandbox.destroyed).toEqual(["sprite-old"]);
    expect(await supersededCount()).toBe(before + 1);
  });

  it("does not count a deletion that failed", async () => {
    const { activities, sandbox } = build({ spriteId: "sprite-old", adapter: "fake" });
    vi.spyOn(sandbox, "destroy").mockRejectedValueOnce(new Error("api down"));
    const before = await supersededCount();
    // The Run keeps its new sandbox. The failed deletion is a leak, and the log names it.
    const output = await activities.prepareSandbox(input);
    expect(output.baseSha).toBe(HEAD);
    expect(await supersededCount()).toBe(before);
  });

  it("destroys nothing when the write superseded no sandbox", async () => {
    const { activities, sandbox } = build({ spriteId: null, adapter: null });
    const before = await supersededCount();
    await activities.prepareSandbox(input);
    expect(sandbox.destroyed).toEqual([]);
    expect(await supersededCount()).toBe(before);
  });

  it("fails a Run whose configuration names an unknown runner, and releases the sandbox", async () => {
    const { activities, sandbox } = build(
      { spriteId: null, adapter: null },
      {},
      undefined,
      new AgentRunnerRegistry([]),
    );
    await expect(activities.prepareSandbox(input)).rejects.toBeInstanceOf(RunConfigurationError);
    expect(sandbox.destroyed.length).toBe(1);
  });
});

describe("the prepareSandbox activity and SDD section 60", () => {
  it("registers every Project secret with the redactor before it prepares anything", async () => {
    const { activities, redactor } = build({ spriteId: null, adapter: null }, { API: "fixture-secret-value" });
    await activities.prepareSandbox(input);
    expect(redactor.redact("the log holds fixture-secret-value")).toBe("the log holds [REDACTED]");
  });

  it("redacts a Project secret that a failed bootstrap command printed", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML, [
      { matcher: /npm ci/, result: { exitCode: 1, stderr: "auth failed for fixture-secret-value" } },
    ]);
    const { activities } = build({ spriteId: null, adapter: null }, { API: "fixture-secret-value" }, sandbox);
    const error = await activities.prepareSandbox(input).catch((thrown: unknown) => thrown);
    expect(String(error)).not.toContain("fixture-secret-value");
    expect(String(error)).toContain("[REDACTED]");
    // The class survives the redaction, so the workflow still recognises the configuration fault.
    expect(error).toBeInstanceOf(RunConfigurationError);
  });

  it("keeps the access token of a clone URL out of the error of a failed clone", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, [
      {
        matcher: /clone/,
        result: {
          exitCode: 128,
          stderr:
            "fatal: authentication failed for https://x-access-token:ghp_tokenvalue000000000000@github.com/acme/app.git",
        },
      },
    ]);
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);
    const withToken = {
      ...input,
      primary: { url: "https://x-access-token:ghp_tokenvalue000000000000@github.com/acme/app.git", ref: "main" },
    };
    const error = await activities.prepareSandbox(withToken).catch((thrown: unknown) => thrown);
    expect(String(error)).not.toContain("ghp_tokenvalue000000000000");
    expect(String(error)).not.toContain("x-access-token");
  });
});

describe("the prepareSandbox activity and the minted clone credential", () => {
  it("mints against the installation of the target repository, scoped to a read-only token", async () => {
    const calls: Array<{ id: string; scope: Record<string, string> | undefined }> = [];
    const tokens = {
      tokenForInstallation: (id: string, scope?: Record<string, string>): Promise<string> => {
        calls.push({ id, scope });
        return Promise.resolve("ghs_minted_clone_credential");
      },
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens);

    await activities.prepareSandbox({ ...input, githubInstallationId: "install-1" });

    expect(calls).toEqual([{ id: "install-1", scope: { contents: "read" } }]);
  });

  it("mints no credential when the repository holds no installation", async () => {
    let minted = false;
    const tokens = {
      tokenForInstallation: (): Promise<string> => {
        minted = true;
        return Promise.resolve("ghs_should_never_mint");
      },
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens);

    await activities.prepareSandbox({ ...input, githubInstallationId: "" });

    expect(minted).toBe(false);
  });

  it("registers the minted clone credential with the redactor before it prepares anything", async () => {
    const tokens = {
      tokenForInstallation: (): Promise<string> => Promise.resolve("ghs_minted_clone_secret_value"),
    };
    const { activities, redactor } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens);

    await activities.prepareSandbox({ ...input, githubInstallationId: "install-1" });

    expect(redactor.redact("a line holding ghs_minted_clone_secret_value")).not.toContain(
      "ghs_minted_clone_secret_value",
    );
  });

  it("converts a deterministic mint failure of the clone credential into a configuration fault", async () => {
    const tokens = {
      tokenForInstallation: (): Promise<string> =>
        Promise.reject(
          new GitHubAppAuthError("the GitHub API answered 401 for installation install-1", 401, "install-1"),
        ),
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens);

    const error = await activities
      .prepareSandbox({ ...input, githubInstallationId: "install-1" })
      .then(() => null)
      .catch((thrown: unknown) => thrown);

    // The workflow recognises a configuration fault only by this class, so a mint rejected at
    // the clone must map to it, exactly as a mint rejected at publish already does.
    expect(error).toBeInstanceOf(RunConfigurationError);
    expect(String(error)).toContain("install-1");
  });

  it("keeps a 5xx mint failure of the clone credential retryable", async () => {
    const tokens = {
      tokenForInstallation: (): Promise<string> =>
        Promise.reject(
          new GitHubAppAuthError("the GitHub API answered 500 for installation install-1", 500, "install-1"),
        ),
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens);

    const error = await activities
      .prepareSandbox({ ...input, githubInstallationId: "install-1" })
      .then(() => null)
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(GitHubAppAuthError);
    expect(error).not.toBeInstanceOf(RunConfigurationError);
  });

  it("scopes the minted clone credential to the checkout and accepted repositories of the same product and installation only", async () => {
    const calls: Array<{ id: string; scope: Record<string, string> | undefined; repositories: readonly string[] | undefined }> = [];
    const tokens = {
      tokenForInstallation: (id: string, scope?: Record<string, string>, repositories?: readonly string[]): Promise<string> => {
        calls.push({ id, scope, repositories });
        return Promise.resolve("ghs_minted_clone_credential");
      },
    };
    const row = (overrides: Record<string, unknown>) => ({
      id: "repo-1",
      tenantId: "tenant-1",
      productId: "product-1",
      fullName: "acme/shared",
      defaultBranch: "main",
      githubInstallationId: "install-1",
      membership: "accepted" as const,
      absentSince: null,
      sandboxMinimum: null,
      ...overrides,
    });
    const repositories = {
      listByProduct: vi.fn().mockResolvedValue([
        row({ id: "r1", fullName: "acme/shared" }),
        row({ id: "r2", fullName: "acme/candidate-only", membership: "candidate" }),
        row({ id: "r3", fullName: "acme/other-install", githubInstallationId: "install-2" }),
        row({ id: "r4", fullName: "acme/absent", absentSince: new Date() }),
        row({ id: "r5", fullName: "acme/other-tenant", tenantId: "tenant-2" }),
      ]),
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, undefined, undefined, tokens, undefined, undefined, { repositories });

    await activities.prepareSandbox({
      ...input,
      primary: { url: "https://github.com/acme/app.git", ref: "main" },
      githubInstallationId: "install-1",
    });

    expect(calls).toEqual([
      {
        id: "install-1",
        scope: { contents: "read" },
        repositories: ["acme/app", "acme/shared"],
      },
    ]);
  });
});

describe("the prepareSandbox activity and the preview configuration", () => {
  const PREVIEW_CONFIG_YAML =
    "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\n" +
    "verify:\n  commands:\n    - name: test\n      run: npm test\n" +
    "preview:\n" +
    "  enabled: true\n" +
    "  command: npm run dev -- --port 8080\n" +
    "  readyUrl: http://127.0.0.1:8080/health\n" +
    "  timeoutSeconds: 60\n";

  it("returns the preview configuration of the repository", async () => {
    const sandbox = sandboxWithConfig(PREVIEW_CONFIG_YAML);
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);
    const output = await activities.prepareSandbox(input);
    expect(output.preview).toEqual({
      enabled: true,
      command: "npm run dev -- --port 8080",
      readyUrl: "http://127.0.0.1:8080/health",
      timeoutSeconds: 60,
    });
  });

  // Issue #43, DI-21.67. A repository with no repair block runs on the Product budget.
  it("takes the Product repair budget when the repository sets none, and the repository budget when it does", async () => {
    const roles = { implementer: null, refiner: null, validator: null, reviewer: null, setup: null, investigator: null, mapper: null, explorer: null, refuter: null };
    const product = { defaultRunner: "opencode", model: null, runners: roles, models: roles, effort: roles, repairMaxAttempts: 4 };
    const products = { findById: () => Promise.resolve(product as unknown as ProductRecord) };
    const fromProduct = build({ spriteId: null, adapter: null }, {}, sandboxWithConfig(DEFAULT_CONFIG_YAML), undefined, undefined, undefined, products);
    expect((await fromProduct.activities.prepareSandbox(input)).runtime).toMatchObject({ repairMaxAttempts: 4, repairBudgetSource: "product" });
    const repository = sandboxWithConfig(`${DEFAULT_CONFIG_YAML}repair:\n  maxAttempts: 1\n`);
    const fromRepository = build({ spriteId: null, adapter: null }, {}, repository, undefined, undefined, undefined, products);
    expect((await fromRepository.activities.prepareSandbox(input)).runtime).toMatchObject({ repairMaxAttempts: 1, repairBudgetSource: "repository" });
  });

  it("reports no preview when the repository configures none", async () => {
    const { activities } = build({ spriteId: null, adapter: null });
    const output = await activities.prepareSandbox(input);
    expect(output.preview).toBeNull();
  });
});

describe("the prepareSandbox activity and skills", () => {
  it("returns the skill lines the manager discovered", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const base = sandbox.onExec;
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "ls") {
        if (last === "/workspace/primary/.agents/skills") {
          return { exitCode: 0, stdout: "routes\n", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "no such directory" };
      }
      if (command.file === "head" && last === "/workspace/primary/.agents/skills/routes/SKILL.md") {
        return { exitCode: 0, stdout: "---\nname: routes\ndescription: Add a route.\n---\n", stderr: "" };
      }
      return base === null ? { exitCode: 0, stdout: "", stderr: "" } : base(command);
    };
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);
    const output = await activities.prepareSandbox(input);
    expect(output.skills.some((line) => line.startsWith("routes — Add a route."))).toBe(true);
  });

  it("returns no skill line when the checkout defines none", async () => {
    const { activities } = build({ spriteId: null, adapter: null });
    const output = await activities.prepareSandbox(input);
    expect(output.skills).toEqual([]);
  });
});

describe("the prepareCheckSandbox activity", () => {
  const PATCH = "diff --git a/package.json b/package.json\n+changed\n";
  const work = {
    spriteId: "work-1",
    adapter: "fake",
    workspacePath: "/workspace",
    primaryPath: "/workspace/primary",
    baseSha: HEAD,
  };

  /** Serves the five commands of a patch capture. `patchFor` decides the patch of each capture. */
  const captureOverrides = (patchFor: (capture: number) => string): Scripted[] => {
    let captures = 0;
    return [
      { matcher: /--name-only/, result: { stdout: "package.json\nsrc/a.ts\n" } },
      { matcher: /write-tree/, result: { stdout: `${"b".repeat(40)}\n` } },
      { matcher: /git --version|core.sshCommand=false -C \S+ --version/, result: { stdout: "git version 2.0.0\n" } },
      {
        matcher: /base64 < "\$0"/,
        get result() {
          captures += 1;
          return { stdout: Buffer.from(patchFor(captures)).toString("base64") };
        },
      },
    ];
  };

  it("applies the patch after the config read and before the bootstrap, in a new sprite, with Factoree's own git", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML, captureOverrides(() => PATCH));
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);

    const checked = await activities.prepareCheckSandbox({ ...input, work, previous: null, attempt: 1 });

    expect(checked.spriteId).not.toBe("work-1");
    const lines = sandbox.commands.map((command) => [command.file, ...command.args].join(" "));
    const configRead = lines.findIndex((line) => line.startsWith("cat") && line.endsWith(".factoree/config.yaml"));
    const apply = lines.findIndex((line) => line.includes(" apply --binary"));
    const bootstrap = lines.findIndex((line) => line.includes("npm ci"));
    expect(configRead).toBeGreaterThanOrEqual(0);
    expect(apply).toBeGreaterThan(configRead);
    expect(bootstrap).toBeGreaterThan(apply);
    // Every git command of the capture and the apply runs by absolute path, with no user config.
    const gitCommands = sandbox.commands.filter((command) => command.args.includes("core.fsmonitor=false"));
    expect(gitCommands.length).toBeGreaterThan(0);
    for (const command of gitCommands.filter((entry) => entry.file !== "/bin/sh")) {
      expect(command.file).toBe("/usr/bin/git");
      expect(command.isolated).toBe(true);
      expect(command.env?.PATH).toBe("/usr/bin:/bin");
    }
    expect(checked.patchSha256).toBe(createHash("sha256").update(PATCH).digest("hex"));
    expect(checked.checkDefiningFiles).toEqual(["package.json"]);
  });

  it("refuses a check sprite that does not hold the captured patch, and deletes it", async () => {
    const sandbox = sandboxWithConfig(
      DEFAULT_CONFIG_YAML,
      captureOverrides((capture) => (capture === 1 ? PATCH : `${PATCH}+tampered\n`)),
    );
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);

    await expect(
      activities.prepareCheckSandbox({ ...input, work, previous: null, attempt: 1 }),
    ).rejects.toThrow(/Factoree checks only the patch it captured/);
    expect(sandbox.destroyed).toHaveLength(1);
    expect(sandbox.destroyed[0]).not.toBe("work-1");
  });

  it("deletes the check sprite of the previous attempt, never the work sprite", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, captureOverrides(() => PATCH));
    const { activities } = build({ spriteId: null, adapter: null }, {}, sandbox);

    await activities.prepareCheckSandbox({
      ...input,
      work,
      previous: { spriteId: "check-old", adapter: "fake", workspacePath: "/workspace" },
      attempt: 2,
    });

    expect(sandbox.destroyed).toEqual(["check-old"]);
  });

  it("captures and applies the patch of each target of a change set in its own folder", async () => {
    // docs/specs/change-sets.md, DI-21.133. Captures 1 and 2 read the work sprite, 3 and 4 the check sprite.
    const API_PATCH = "diff --git a/api.ts b/api.ts\n+api\n";
    const WEB_PATCH = "diff --git a/web.ts b/web.ts\n+web\n";
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, captureOverrides((capture) => (capture % 2 === 1 ? API_PATCH : WEB_PATCH)));
    const { activities, runs } = build({ spriteId: null, adapter: null }, {}, sandbox);
    const targets = [
      { repository: "acme/api", url: "https://github.com/acme/api.git", ref: HEAD, githubInstallationId: "" },
      { repository: "acme/web", url: "https://github.com/acme/web.git", ref: HEAD, githubInstallationId: "" },
    ];

    const checked = await activities.prepareCheckSandbox({
      ...input,
      primary: { url: "https://github.com/acme/api.git", ref: HEAD },
      targets,
      work: {
        ...work,
        primaryPath: "/workspace/targets/acme/api",
        targets: [
          { repository: "acme/api", path: "/workspace/targets/acme/api", baseSha: HEAD },
          { repository: "acme/web", path: "/workspace/targets/acme/web", baseSha: HEAD },
        ],
      },
      previous: null,
      attempt: 1,
    });

    const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
    expect(checked.checkedTargets?.map((target) => [target.repository, target.path, target.patchSha256])).toEqual([
      ["acme/api", "/workspace/targets/acme/api", sha(API_PATCH)],
      ["acme/web", "/workspace/targets/acme/web", sha(WEB_PATCH)],
    ]);
    expect(checked.patchSha256).toBe(sha(`acme/api ${sha(API_PATCH)}\nacme/web ${sha(WEB_PATCH)}\n`));
    expect(checked.changedFiles).toEqual([
      "acme/api/package.json",
      "acme/api/src/a.ts",
      "acme/web/package.json",
      "acme/web/src/a.ts",
    ]);
    const applies = sandbox.commands.filter((command) => command.args.includes("apply")).map((command) => command.args[command.args.indexOf("-C") + 1]);
    expect(applies).toEqual(["/workspace/targets/acme/api", "/workspace/targets/acme/web"]);
    expect(runs.recordLastPatch.mock.calls.map((call: unknown[]) => String(call[2]))).toEqual(["acme/api", "acme/web"]);
  });

  // docs/specs/check-file-policy.md. A test file the merge only adds weakens nothing, so no mark may name it.
  it("names the edited and deleted test files of a bring-current merge, and no added one", async () => {
    const status = ["M", "src/a.ts", "M", "tests/a.test.ts", "D", "tests/b.test.ts", "A", "tests/new.test.ts", "M", "checks/total.sh", ""].join("\0");
    const bring = async (extra: object) => {
      const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, [{ matcher: /--name-status/, result: { stdout: status } }, ...captureOverrides(() => PATCH)]);
      const { activities, runs } = build({ spriteId: null, adapter: null }, {}, sandbox);
      runs.lastPatch.mockResolvedValue(Buffer.from(PATCH).toString("base64"));
      return activities.prepareBringCurrentSandbox({
        ...input,
        primary: { url: "https://github.com/acme/api.git", ref: HEAD },
        patchSha256: createHash("sha256").update(PATCH).digest("hex"),
        ...extra,
      });
    };
    expect((await bring({ testPaths: ["checks/total.sh"] })).testFiles).toEqual(["tests/a.test.ts", "tests/b.test.ts", "checks/total.sh"]);
    const targets = ["api", "web"].map((name) => ({ repository: `acme/${name}`, url: `https://github.com/acme/${name}.git`, ref: HEAD, githubInstallationId: "" }));
    expect((await bring({ targets, mergeRepository: "acme/api", testPaths: ["acme/web/checks/total.sh"] })).testFiles).toEqual([
      "acme/api/tests/a.test.ts",
      "acme/api/tests/b.test.ts",
      "acme/web/tests/a.test.ts",
      "acme/web/tests/b.test.ts",
      "acme/web/checks/total.sh",
    ]);
  });
});

// docs/specs/sandbox-provider-spillover.md. A work sprite create that fails at the provider moves
// the run: the provider is down for a while, the held slots go back, and the run is unpinned.
describe("the prepareSandbox activity when the provider fails the create", () => {
  it("marks the provider down, gives back the held slots, unpins the run, and asks for a new selection", async () => {
    const failover = { markDown: vi.fn().mockResolvedValue(undefined), releaseHolds: vi.fn().mockResolvedValue(undefined) };
    const { activities, sandbox, runs } = build(
      { spriteId: null, adapter: null },
      {},
      sandboxWithConfig(DEFAULT_CONFIG_YAML),
      undefined,
      undefined,
      failover,
    );
    vi.spyOn(sandbox, "create").mockRejectedValueOnce(new SandboxCreateError("kiln", new Error("connection refused")));

    await expect(activities.prepareSandbox(input)).rejects.toBeInstanceOf(SandboxProviderDownError);
    expect(failover.markDown).toHaveBeenCalledWith("kiln", expect.any(Date), expect.stringContaining("connection refused"));
    expect(failover.releaseHolds).toHaveBeenCalledWith("run-1");
    expect(runs.setSandboxProvider).toHaveBeenCalledWith("tenant-1", "run-1", null);
  });

  it("leaves any other preparation fault as it is", async () => {
    const failover = { markDown: vi.fn().mockResolvedValue(undefined), releaseHolds: vi.fn().mockResolvedValue(undefined) };
    const { activities, sandbox } = build(
      { spriteId: null, adapter: null },
      {},
      sandboxWithConfig(DEFAULT_CONFIG_YAML),
      undefined,
      undefined,
      failover,
    );
    vi.spyOn(sandbox, "create").mockRejectedValueOnce(new Error("disk full"));

    await expect(activities.prepareSandbox(input)).rejects.toThrow("disk full");
    expect(failover.markDown).not.toHaveBeenCalled();
  });
});

/**
 * docs/specs/provider-unreachable.md, section 4. The work sandbox of an unreachable-provider retry is
 * released by `destroySandbox`, and by the next `prepareSandbox` when that release failed.
 */
describe("the release of a superseded work sandbox", () => {
  const destroyInput = {
    tenantId: "tenant-1",
    runId: "run-1",
    spriteId: "sprite-old",
    adapter: "fake",
    workspacePath: "/workspace",
    reason: "SUPERSEDED",
  };

  it("leaves the run row untouched when the sandbox destroy fails", async () => {
    const { activities, sandbox, runs } = build({ spriteId: null, adapter: null });
    vi.spyOn(sandbox, "destroy").mockRejectedValueOnce(new Error("provider api down"));

    await expect(activities.destroySandbox(destroyInput)).rejects.toThrow("provider api down");

    // The row still names the sprite, so the next preparation or the reaper can release it.
    expect(runs.clearSandbox).not.toHaveBeenCalled();
  });

  it("clears the run row and counts the release when the destroy succeeds", async () => {
    const { activities, sandbox, runs } = build({ spriteId: null, adapter: null });
    const before = await supersededCount();

    await activities.destroySandbox(destroyInput);

    expect(sandbox.destroyed).toEqual(["sprite-old"]);
    expect(runs.clearSandbox).toHaveBeenCalledWith("tenant-1", "run-1");
    expect(await supersededCount()).toBe(before + 1);
  });

  it("lets a later preparation release the sprite a failed destroy left on the run row", async () => {
    // sandbox.destroy failed, so the row still names sprite-old, and setSandbox reports it as superseded.
    const { activities, sandbox, runs } = build({ spriteId: "sprite-old", adapter: "fake" });
    vi.spyOn(sandbox, "destroy").mockRejectedValueOnce(new Error("provider api down"));
    await expect(activities.destroySandbox(destroyInput)).rejects.toThrow("provider api down");
    const before = await supersededCount();

    const output = await activities.prepareSandbox(input);

    expect(output.baseSha).toBe(HEAD);
    expect(sandbox.destroyed).toEqual(["sprite-old"]);
    expect(runs.setSandbox).toHaveBeenCalledTimes(1);
    expect(await supersededCount()).toBe(before + 1);
  });

  it("releases an already destroyed sprite without error when only the row clear failed", async () => {
    // sandbox.destroy succeeded, clearSandbox failed, so the row names a sprite that no longer exists.
    const { activities, sandbox, runs } = build({ spriteId: "sprite-old", adapter: "fake" });
    runs.clearSandbox.mockRejectedValueOnce(new Error("database down"));
    await expect(activities.destroySandbox(destroyInput)).rejects.toThrow("database down");
    expect(sandbox.destroyed).toEqual(["sprite-old"]);
    // A real provider refuses to destroy a sprite it no longer knows. The release must absorb that.
    vi.spyOn(sandbox, "destroy").mockRejectedValueOnce(new Error("sprite sprite-old not found"));

    const output = await activities.prepareSandbox(input);

    expect(output.baseSha).toBe(HEAD);
    expect(runs.setSandbox).toHaveBeenCalledTimes(1);
  });
});

/**
 * docs/specs/provider-unreachable.md, section 4. A work sandbox that replaces an earlier one keeps the
 * frozen skill resolution of the run: it takes the exact pinned name, version and digest, verifies
 * them, and never changes what the run recorded.
 */
describe("the prepareSandbox activity and a frozen skill resolution", () => {
  const registrySettings = { kind: "skael" as const, url: "https://skael.test", set: "go-tools" };
  const archive = (text: string): Uint8Array => new TextEncoder().encode(text);
  const lintV1 = { name: "lint", version: 1, archive: archive("lint v1") };
  const lintV2 = { name: "lint", version: 2, archive: archive("lint v2") };
  const withDigest = (skill: { name: string; version: number; archive: Uint8Array }) => ({ ...skill, sha256: sha256Hex(skill.archive) });
  const resolutionOf = (skills: ReturnType<typeof withDigest>[]): SkillResolution => ({
    set: "go-tools",
    id: resolutionIdOf(skills),
    complete: true,
    skills,
  });
  const frozen = resolutionOf([withDigest(lintV1)]);
  const moved = resolutionOf([withDigest(lintV2)]);
  const rowOf = (skill: ReturnType<typeof withDigest>, activated: boolean): RunSkill => ({
    scope: "registry",
    name: skill.name,
    path: `/workspace/registry-skills/.agents/skills/${skill.name}/SKILL.md`,
    version: skill.version,
    sha256: skill.sha256,
    listed: true,
    activated,
  });

  /** A run store that holds `rows` and `resolution`, and records every write. */
  const storeOf = (rows: RunSkill[], resolution: { set: string | null; id: string } | null) => {
    const store = {
      replace: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue(rows),
      resolutionOf: vi.fn().mockResolvedValue(resolution),
      markActivated: vi.fn().mockResolvedValue(undefined),
      recordProposal: vi.fn().mockResolvedValue(undefined),
      listProposals: vi.fn().mockResolvedValue([]),
    };
    return store satisfies RunSkillStore;
  };

  /**
   * A registry whose defaults moved to `moved`. `pinned` answers a pinned resolution (the recorded one
   * by default), and null makes a registry that has no pinned resolution.
   */
  const registryOf = (pinned: ((id: string) => Promise<SkillResolution>) | null = () => Promise.resolve(frozen)) => {
    const resolve = vi.fn().mockResolvedValue({ kind: "archives", resolution: moved });
    const resolvePinned = vi.fn((pins: { id: string }) => (pinned ?? (() => Promise.reject(new Error("unsupported"))))(pins.id));
    const registry = {
      scope: "registry" as const,
      resolve,
      ...(pinned === null ? {} : { resolvePinned }),
      reportActivations: vi.fn(),
      reportOutcome: vi.fn(),
      submit: vi.fn(),
    };
    return { registry: registry as unknown as SkillRegistry, resolve, resolvePinned };
  };

  const prepareWith = (store: RunSkillStore, registry: SkillRegistry) =>
    build(
      { spriteId: "sprite-old", adapter: "fake" },
      { [SKILL_REGISTRY_KEY_SECRET]: "sk-1" },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { skills: store, registries: () => registry },
    );
  const registryInput = { ...input, skillRegistry: registrySettings };
  const deliveredArchives = (sandbox: FakeSandbox): string[] =>
    [...sandbox.files.entries()].filter(([path]) => path.endsWith(".b64")).map(([, content]) => Buffer.from(content, "base64").toString("utf8"));

  it("takes a first preparation from the registry and records the resolution", async () => {
    const store = storeOf([], null);
    const { registry, resolve, resolvePinned } = registryOf();
    const { activities, sandbox } = prepareWith(store, registry);

    await activities.prepareSandbox(registryInput);

    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolvePinned).not.toHaveBeenCalled();
    expect(deliveredArchives(sandbox)).toEqual(["lint v2"]);
    expect(store.replace).toHaveBeenCalledTimes(1);
  });

  it("delivers the pinned skills to the replacement even though the registry defaults moved", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), true)], { set: "go-tools", id: frozen.id });
    const { registry, resolve, resolvePinned } = registryOf();
    const { activities, sandbox } = prepareWith(store, registry);

    await activities.prepareSandbox(registryInput);

    expect(resolvePinned).toHaveBeenCalledWith({
      set: "go-tools",
      id: frozen.id,
      skills: [{ name: "lint", version: 1, sha256: sha256Hex(lintV1.archive) }],
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(deliveredArchives(sandbox)).toEqual(["lint v1"]);
  });

  it("never replaces the run skills of a replacement, so the resolution and the activation flags stay", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), true)], { set: "go-tools", id: frozen.id });
    const { registry } = registryOf();
    const { activities } = prepareWith(store, registry);

    await activities.prepareSandbox(registryInput);

    expect(store.replace).not.toHaveBeenCalled();
    expect(store.markActivated).not.toHaveBeenCalled();
  });

  it("fails explicitly when the pinned archives do not give the recorded resolution id, and keeps the stored skills", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), false)], { set: "go-tools", id: frozen.id });
    // The registry answers with a resolution that differs from the recorded one.
    const { registry, resolve } = registryOf(() => Promise.resolve(moved));
    // Defaults moved too, so the current resolution cannot stand in for the recorded one.
    const { activities, sandbox } = prepareWith(store, registry);

    const error = await activities.prepareSandbox(registryInput).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RunConfigurationError);
    expect((error as Error).message).toContain(frozen.id);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(store.replace).not.toHaveBeenCalled();
    // No sandbox of the replacement exists, so none is left behind, and the old one is not released.
    expect(sandbox.calls).not.toContain("create");
    expect(sandbox.destroyed).toEqual([]);
  });

  it("fails explicitly when the registry cannot serve the pinned content", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), false)], { set: "go-tools", id: frozen.id });
    const { registry } = registryOf(() =>
      Promise.reject(new SkillRegistryError("Skael answered 404 for GET /api/skills/lint/versions/1/download", true)),
    );
    const { activities } = prepareWith(store, registry);

    const error = await activities.prepareSandbox(registryInput).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RunConfigurationError);
    expect((error as Error).message).toContain("404");
    expect(store.replace).not.toHaveBeenCalled();
  });

  it("fails explicitly when the registry cannot re-deliver pins and its current resolution differs", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), false)], { set: "go-tools", id: frozen.id });
    // A registry with no pinned resolution, whose defaults moved.
    const { registry } = registryOf(null);
    const { activities } = prepareWith(store, registry);

    const error = await activities.prepareSandbox(registryInput).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RunConfigurationError);
    expect((error as Error).message).toContain(frozen.id);
    expect(store.replace).not.toHaveBeenCalled();
  });

  it("accepts the current resolution of a registry with no pin support when it equals the recorded one", async () => {
    // Also the case of a registry skill that a repository skill of the same name shadowed: the rows
    // cannot rebuild the resolution, and the unchanged current resolution can.
    const store = storeOf([], { set: "go-tools", id: frozen.id });
    const { registry, resolve } = registryOf(null);
    resolve.mockResolvedValue({ kind: "archives", resolution: frozen });
    const { activities, sandbox } = prepareWith(store, registry);

    await activities.prepareSandbox(registryInput);

    expect(deliveredArchives(sandbox)).toEqual(["lint v1"]);
    expect(store.replace).not.toHaveBeenCalled();
  });

  it("fails explicitly when the product no longer names the registry of a frozen resolution", async () => {
    const store = storeOf([rowOf(withDigest(lintV1), false)], { set: "go-tools", id: frozen.id });
    const { registry } = registryOf();
    const { activities } = prepareWith(store, registry);

    const error = await activities.prepareSandbox({ ...input, skillRegistry: null }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RunConfigurationError);
    expect((error as Error).message).toContain(frozen.id);
    expect(store.replace).not.toHaveBeenCalled();
  });
});
