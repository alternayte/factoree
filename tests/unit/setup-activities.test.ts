import { MockActivityEnvironment } from "@temporalio/testing";
import { describe, expect, it } from "vitest";
import { createSetupActivities, type SetupActivityDependencies } from "~/activities/setup.activities.js";
import type { HostCredential } from "~/domain/products/host-credentials.js";
import type { RepositorySetupRecord, RepositorySetupStore } from "~/domain/setup/repository-setup.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { FakeSandbox } from "../support/fake-sandbox.js";

const setupRow: RepositorySetupRecord = {
  id: "setup-1",
  tenantId: "tenant-1",
  productId: "product-1",
  repositoryFullName: "acme/anthology",
  githubInstallationId: "42",
  workflowId: "repository-setup:tenant-1:acme/anthology",
  status: "queued",
  pullRequestUrl: null,
  report: null,
  failureMessage: null,
  sessionUsage: null,
  followUpSetupId: null,
  inputKey: null,
  skippedFromSetupId: null,
  temporalRunId: null,
  proofMs: null,
  warm: null,
  derivedHosts: null,
  warmProofMs: null,
  sandboxFault: null,
  openSpec: false,
  createdAt: new Date(0),
  endedAt: null,
};

interface World {
  previous?: RepositorySetupRecord | null;
  latest?: RepositorySetupRecord | null;
  files?: Record<string, string>;
  testSecrets?: string[];
  /** Product secrets with their values, for the secret scan of the setup patch. */
  secretValues?: Record<string, string>;
  hostCredentials?: HostCredential[];
  /** The session result over a finished session. */
  result?: { completed: boolean; outcome: string; summary: string };
}

const build = (status: string, world: World = {}) => {
  const previous = world.previous ?? null;
  const sandbox = new FakeSandbox();
  sandbox.onExec = (command) => {
    if (command.file === "git" && command.args.includes("status")) return { exitCode: 0, stdout: status, stderr: "" };
    if (command.file === "git" && command.args.includes("rev-parse")) return { exitCode: 0, stdout: `${"a".repeat(40)}\n`, stderr: "" };
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  const updates: Array<Partial<RepositorySetupRecord>> = [];
  const setups: RepositorySetupStore = {
    create: () => Promise.reject(new Error("unused")),
    findById: () => Promise.resolve(setupRow),
    latestByProduct: () => Promise.resolve([]),
    previousWithReport: () => Promise.resolve(previous),
    unsettledPullRequests: () => Promise.resolve([]),
    latestEnded: () => Promise.resolve(world.latest ?? null),
    listForRepository: () => Promise.resolve([]),
    update: (_id, patch) => {
      updates.push(patch);
      return Promise.resolve();
    },
  };
  const runs: string[] = [];
  const prompts: string[] = [];
  const dependencies = {
    setups,
    products: { findById: () => Promise.resolve({ id: "product-1", slug: "anthology", linearTeamKey: "FAC", allowedDomains: ["api.deepseek.com"], sandboxRetentionHours: 24, defaultRunner: "opencode", model: null, runners: { implementer: null, refiner: null, validator: null, reviewer: null, setup: null, investigator: null, mapper: null, explorer: null, refuter: null }, models: { implementer: null, refiner: null, validator: null, reviewer: null, setup: null, investigator: null, mapper: null, explorer: null, refuter: null }, effort: { implementer: null, refiner: null, validator: null, reviewer: null, setup: null, investigator: null, mapper: null, explorer: null, refuter: null } }) },
    sandbox,
    runners: {
      get: () => ({
        run: (input: { role: string; prompt: string }) => {
          runs.push(input.role);
          prompts.push(input.prompt);
          return Promise.resolve({ completed: true, summary: "", exitCode: 0, outcome: "finished", usage: null, model: null, effort: null, session: { sessionId: "s", processId: "p" }, ...world.result });
        },
      }),
    },
    secrets: {
      list: () =>
        Promise.resolve([...(world.testSecrets ?? []), ...Object.keys(world.secretValues ?? {})].map((name) => ({ name, kind: "test", injectIntoImplementer: false }))),
      get: (_tenant: string, _product: string, name: string) => Promise.resolve(world.secretValues?.[name] ?? null),
      listNames: () => Promise.resolve([]),
    },
    tokens: { tokenForInstallation: () => Promise.resolve("ghs_token") },
    discoveryClient: { listInstallationRepositories: () => Promise.resolve([{ fullName: "acme/anthology", defaultBranch: "main" }]) },
    repositoryFiles: {
      headSha: () => Promise.resolve("b".repeat(40)),
      readFile: (_fullName: string, path: string) => Promise.resolve(world.files?.[path] ?? null),
    },
    hostCredentials: () => Promise.resolve({ credentials: world.hostCredentials ?? [], hosts: [], bindings: [], refreshes: false }),
    browser: { name: "unused" },
    previewProbe: () => Promise.resolve(null),
    pullRequests: () => ({}),
    gitAuthor: () => Promise.resolve({ name: "Factoree", email: "f@example.test" }),
    repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    redactor: new Redactor(),
    logger: createLogger({ level: "error", redactor: new Redactor() }),
  } as unknown as SetupActivityDependencies;
  const activities = createSetupActivities(dependencies);
  /** The workflow's order: the inputs and the key, then the session when the setup does not skip. */
  const session = async () => {
    const prepared = await activities.prepareSetup({ setupId: "setup-1", temporalRunId: "run-1" });
    if (prepared.kind !== "run") throw new Error(`the setup did not run: ${prepared.kind}`);
    return activities.runSetupSession({ setupId: "setup-1", prepared });
  };
  return { activities, session, sandbox, updates, runs, prompts };
};

/** The answer of the sandbox to the read of a small file: its size, then its bytes. */
const sandboxFile = (text: string) => ({ exitCode: 0, stdout: `${String(Buffer.byteLength(text))}\n${Buffer.from(text).toString("base64")}\n`, stderr: "" });

describe("runSetupSession (repository-setup-and-services.md)", () => {
  it("runs the setup role and refuses a session that changed a file outside .factoree/", async () => {
    const { session, sandbox, updates, runs } = build("?? .factoree/config.yaml\0 M src/Program.cs\0");
    const outcome = await session();
    expect(runs).toEqual(["setup"]);
    expect(outcome).toEqual({
      kind: "failed",
      reason: "The setup agent changed files outside .factoree/, so Factoree refused the setup: src/Program.cs.",
    });
    expect(updates[0]).toEqual({ status: "running", temporalRunId: "run-1" });
    expect(sandbox.calls).toContain("destroy");
  });

  it("names the agent error when a failed session wrote no config (GitHub issue 37)", async () => {
    const { session, sandbox } = build("", {
      result: { completed: false, outcome: "failed", summary: "Anthropic API key is missing. Pass it using the 'apiKey' parameter." },
    });
    const exec = sandbox.onExec;
    sandbox.onExec = (command) =>
      command.file === "cat" && command.args[0]?.endsWith(".factoree/config.yaml") ? { exitCode: 1, stdout: "", stderr: "No such file" } : (exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" });
    expect(await session()).toEqual({
      kind: "failed",
      reason:
        "The setup agent wrote no .factoree/config.yaml. The agent session failed: Anthropic API key is missing. Pass it using the 'apiKey' parameter.",
    });
  });

  it("gives an invalid config back to the agent once, while its sandbox lives (DI-21.742)", async () => {
    // factoree 2026-12-31: verify commands named after npm scripts, such as `ui:lint`, lost a session of 36 minutes.
    const config = (name: string): string =>
      `version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nbootstrap:\n  command: npm ci\nverify:\n  commands:\n    - name: ${name}\n      run: npm run ui:lint\n`;
    const { session, sandbox, runs, prompts } = build("");
    const exec = sandbox.onExec;
    sandbox.onExec = (command) =>
      command.args.some((arg) => arg.endsWith(".factoree/config.yaml")) ? { exitCode: 0, stdout: config(runs.length > 1 ? "ui-lint" : "ui:lint"), stderr: "" } : (exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" });
    expect(await session()).toMatchObject({ kind: "proposed", proposal: expect.stringContaining("name: ui-lint") as string });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("verify.commands.0.name: must be lower case letters, digits, dot, underscore, or hyphen");
  });

  it("reaches only the repository, the ecosystem host list and the product allow list", async () => {
    const { session, sandbox } = build("");
    await session();
    const policy = sandbox.policies[0]!.allowedDomains;
    expect(policy).toContain("github.com");
    expect(policy).toContain("api.nuget.org");
    expect(policy).toContain("api.deepseek.com");
    expect(policy).not.toContain("example.org");
  });

  it("names the parts the previous setup could not prove (DI-21.18)", async () => {
    // anthology: a setup pull request holds only the proven parts, and the next agent kept that
    // config as it was. It never tried the test command or the account again.
    const previous: RepositorySetupRecord = {
      ...setupRow,
      id: "setup-0",
      report: {
        parts: [
          { kind: "bootstrap", name: "bootstrap", passed: true, reason: null },
          { kind: "verify", name: "test", passed: false, reason: "it exited with code 1" },
          { kind: "account", name: "member", passed: false, reason: "the sign-in failed at step 2" },
        ],
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        fakes: [],
        appChanges: [],
      },
    };
    const { session, prompts } = build("", { previous });
    await session();
    expect(prompts[0]).toContain("- verify `test`: it exited with code 1\n- account `member`: the sign-in failed at step 2");
    expect(prompts[0]).not.toContain("bootstrap: null");
  });
});

describe("proveAndPublishSetup (DI-21.20)", () => {
  it("proves an empty patch against the default branch and ends unchanged, with no pull request", async () => {
    // anthology 2026-11-06: the agent kept the merged config, every gap needed an app change, and
    // git apply refused the empty patch, so the setup failed.
    const { activities, sandbox } = build("");
    const proof = await activities.proveAndPublishSetup({
      setupId: "setup-1",
      session: {
        kind: "proposed",
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal: "version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nverify:\n  commands:\n    - name: build\n      run: dotnet build\n",
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: ["src/Api/TmdbClient.cs hard-codes the TMDB base URL. Read it from TMDB__BaseUrl."],
        warm: false,
      },
    });
    expect(proof).toEqual({ status: "unchanged", pullRequestUrl: null, failureMessage: null });
    expect(sandbox.calls).toContain("destroy");
  });

  it("fails the bootstrap that passes cold and fails after a warm restore (GitHub issue 59)", async () => {
    // FAC on E2B: `func bundles download` passed in the setup sandbox and failed in every run that
    // restored the warm snapshot, because the proof never ran the bootstrap a second time.
    const { activities, sandbox, updates } = build("");
    const scripts: string[] = [];
    let restored = false;
    const exec = sandbox.onExec;
    sandbox.onExec = (command) => {
      if (command.file === "sh" && (command.args.at(-1) ?? "").includes("func bundles download")) {
        scripts.push(command.args.at(-1) ?? "");
        return restored ? { exitCode: 1, stdout: "", stderr: "Cannot download extension bundles while in offline mode." } : { exitCode: 0, stdout: "", stderr: "" };
      }
      return exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" };
    };
    const removed: string[] = [];
    Object.defineProperty(sandbox, "warmSnapshots", {
      value: {
        template: "t",
        take: () => Promise.resolve("snap-1"),
        restore: () => {
          restored = true;
          return Promise.resolve({ id: "restored", adapter: "fake", workspacePath: "/workspace" });
        },
        remove: (id: string) => {
          removed.push(id);
          return Promise.resolve(true);
        },
      },
    });
    const proof = await activities.proveAndPublishSetup({
      setupId: "setup-1",
      session: {
        kind: "proposed",
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal:
          "version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nbootstrap:\n  command: func bundles download\nverify:\n  commands:\n    - name: build\n      run: dotnet build\n",
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: [],
        warm: false,
      },
    });
    expect(scripts).toHaveLength(2);
    // The proof runs the bootstrap as a run does: with pipefail where the shell has it.
    expect(scripts[0]).toContain("set -o pipefail");
    expect(proof.status).toBe("failed");
    expect(proof.failureMessage).toContain("The bootstrap failed after a warm restore");
    expect(removed).toEqual(["snap-1"]);
    expect(updates.some((update) => typeof update.warmProofMs === "number")).toBe(true);
  });
});

describe("proveAndPublishSetup with a refused host credential (docs/specs/host-credential-health.md)", () => {
  it.each(["func bundles download", "docker up", "dotnet build", "dotnet report", "dotnet cover", "npm start"])("fails the setup and names the credential when `%s` meets the refusal", async (failing) => {
    const { activities, sandbox, updates } = build("", {
      hostCredentials: [
        {
          kind: "header",
          host: "nuget.pkg.github.com",
          username: null,
          headerName: "Authorization",
          pathPrefix: "/acme/",
          realmHost: null,
          realmPath: null,
          redirectHosts: [],
          repositories: [],
          githubInstallationId: null,
        },
      ],
    });
    const exec = sandbox.onExec;
    Object.assign(sandbox, { capabilities: { ...sandbox.capabilities, supportsDocker: true } });
    // The refusal stands before 60 KB of output, so the excerpt and the retained log both miss it.
    const log = `note: 401 Unauthorized https://nuget.pkg.github.com/acme/index.json\n${"building the project\n".repeat(3000)}`;
    sandbox.onExec = (command) =>
      (command.file === "sh" && (command.args.at(-1) ?? "").includes(failing)) || (failing === "docker up" && command.file === "docker" && command.args.includes("up"))
        ? { exitCode: 1, stdout: log, stderr: "" }
        : command.file === "/bin/sh" && /(?:report|cover)\.xml$/.test(command.args[2] ?? "")
          ? sandboxFile("<none/>")
          : (exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" });
    const start = sandbox.startProcess.bind(sandbox);
    // The preview command always exits, so only its own case holds the refusal.
    sandbox.startProcess = async (ref, command) => {
      const process = await start(ref, command);
      if (command.args.at(-1) === "npm start") sandbox.finishProcess(process.id, { exitCode: 1, stdout: failing === "npm start" ? log : "" });
      return process;
    };
    const proof = await activities.proveAndPublishSetup({
      setupId: "setup-1",
      session: {
        kind: "proposed",
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal:
          "version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nbootstrap:\n  command: func bundles download\nverify:\n  commands:\n    - name: test\n      run: dotnet test\n    - name: build\n      run: dotnet build\n  testReport:\n    run: dotnet report\n    report: report.xml\n  coverage:\n    run: dotnet cover\n    report: cover.xml\nservices:\n  compose: compose.yaml\npreview:\n  enabled: true\n  command: npm start\n  readyUrl: http://localhost:3000/\n  timeoutSeconds: 1\n",
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: [],
        warm: false,
      },
    });
    expect(proof).toMatchObject({ status: "failed", pullRequestUrl: null });
    expect(proof.failureMessage).toContain("nuget.pkg.github.com refused the host credential of this product");
    expect(proof.failureMessage).toContain("Replace the secret");
    const parts = updates.flatMap((update) => update.report?.parts ?? []).filter((part) => part.reason?.includes("refused the host credential"));
    expect(parts).toHaveLength(1);
  });
});

describe("proveAndPublishSetup (docs/specs/secret-in-patch.md)", () => {
  it("fails the services part that holds a product secret and opens no pull request", async () => {
    const value = ["pg", "pass", "7d1e9c"].join("-");
    const { activities, sandbox, updates } = build("", { secretValues: { DATABASE_PASSWORD: value } });
    const patch = [
      "diff --git a/.factoree/compose.yaml b/.factoree/compose.yaml",
      "new file mode 100644",
      "index 0000000000000000000000000000000000000000..1111111111111111111111111111111111111111",
      "--- /dev/null",
      "+++ b/.factoree/compose.yaml",
      "@@ -0,0 +1,4 @@",
      "+services:",
      "+  db:",
      "+    environment:",
      `+      POSTGRES_PASSWORD: ${value}`,
      "",
    ].join("\n");
    const exec = sandbox.onExec;
    sandbox.onExec = (command) => {
      if (command.args.includes("--name-only")) return { exitCode: 0, stdout: ".factoree/compose.yaml\n", stderr: "" };
      if ((command.args[1] ?? "").startsWith("base64 <")) return { exitCode: 0, stdout: Buffer.from(patch).toString("base64"), stderr: "" };
      return exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" };
    };
    const proof = await activities.proveAndPublishSetup({
      setupId: "setup-1",
      session: {
        kind: "proposed",
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal: "version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nverify:\n  commands:\n    - name: build\n      run: dotnet build\n",
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: [],
        warm: false,
      },
    });
    expect(proof.status).toBe("failed");
    expect(proof.pullRequestUrl).toBeNull();
    expect(proof.failureMessage).toContain(".factoree/compose.yaml, line 4: the secret DATABASE_PASSWORD");
    const report = updates.find((update) => update.report !== undefined)?.report;
    expect(report?.parts).toContainEqual(expect.objectContaining({ kind: "services", passed: false }));
    expect(JSON.stringify(report)).not.toContain(value);
    expect(proof.failureMessage).not.toContain(value);
  });
});

describe("proveAndPublishSetup (docs/specs/proof-without-a-page.md)", () => {
  it("keeps the probe that reads with its proof input and leaves out a failed probe, an unproven probe, an unsupported coverage report and a test report with no test", async () => {
    const { activities, sandbox, updates } = build("");
    const probeRuns: Array<{ run: string; input: string | undefined }> = [];
    const exec = sandbox.onExec;
    sandbox.onExec = (command) => {
      const script = command.args.at(-1) ?? "";
      if (command.file === "sh" && script.includes("exec -T")) {
        probeRuns.push({ run: script, input: command.env?.FACTOREE_PROBE_INPUT });
        return script.includes("exec -T db") ? { exitCode: 0, stdout: "1\n", stderr: "" } : { exitCode: 1, stdout: "", stderr: "service \"queue\" is not running" };
      }
      if (command.file === "/bin/sh" && command.args[2]?.endsWith("coverage/clover.xml")) return sandboxFile('<?xml version="1.0"?>\n<coverage generated="1" clover="3.2.0"><project timestamp="1"/></coverage>\n');
      if (command.file === "/bin/sh" && command.args[2]?.endsWith("junit.xml")) return sandboxFile("<testsuites></testsuites>");
      return exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" };
    };
    const proposal = [
      "version: 1",
      "identity:\n  product: anthology\n  linear:\n    teamKey: FAC",
      "verify:\n  commands:\n    - name: build\n      run: tsc --noEmit\n  coverage:\n    run: npx jest --coverage --coverageReporters=clover\n    report: coverage/clover.xml\n  testReport:\n    run: npx vitest run --reporter=junit --outputFile=junit.xml\n    report: junit.xml",
      "probes:",
      "  db:\n    run: docker compose exec -T db psql -At -c \"$FACTOREE_PROBE_INPUT\"\n    description: SQL on the app database.",
      "  cache:\n    run: docker compose exec -T cache redis-cli $FACTOREE_PROBE_INPUT\n    description: A Redis command.",
      "  queue:\n    run: docker compose exec -T queue rabbitmqctl $FACTOREE_PROBE_INPUT\n    description: A rabbitmqctl command.",
      "",
    ].join("\n");

    await activities.proveAndPublishSetup({
      setupId: "setup-1",
      session: {
        kind: "proposed",
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal,
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: [],
        warm: false,
        probeInputs: { db: "SELECT 1", queue: "list_queues" },
      },
    });

    expect(probeRuns.map((run) => run.input)).toEqual(["SELECT 1", "list_queues"]);
    const parts = updates.find((update) => update.report !== undefined)?.report?.parts ?? [];
    expect(parts).toContainEqual({ kind: "probe", name: "db", passed: true, reason: null });
    expect(parts).toContainEqual({ kind: "probe", name: "cache", passed: false, reason: "the setup agent named no proof input for it" });
    expect(parts).toContainEqual(expect.objectContaining({ kind: "probe", name: "queue", passed: false, reason: "it exited with code 1 with the input `list_queues`" }));
    expect(parts.find((part) => part.kind === "coverage")?.reason).toContain("coverage format not supported");
    expect(parts.find((part) => part.kind === "test-report")?.reason).toBe("junit.xml names no test");
    const proven = [...sandbox.files.entries()].find(([path]) => path.endsWith(".factoree/config.yaml"))?.[1] ?? "";
    expect(proven).toContain("db:");
    expect(proven).not.toContain("cache:");
    expect(proven).not.toContain("queue:");
    expect(proven).not.toContain("coverage:");
    expect(proven).not.toContain("testReport:");
  });

  it("leaves the test report out and keeps the other parts when little time of the proof is left (DI-21.561)", async () => {
    const { activities, sandbox, updates } = build("");
    const scripts: string[] = [];
    const exec = sandbox.onExec;
    sandbox.onExec = (command) => {
      if (command.file === "sh") scripts.push(command.args.at(-1) ?? "");
      return exec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" };
    };
    const input = {
      setupId: "setup-1",
      session: {
        kind: "proposed" as const,
        defaultBranch: "main",
        baseSha: "a".repeat(40),
        patchBase64: "",
        proposal:
          "version: 1\nidentity:\n  product: anthology\n  linear:\n    teamKey: FAC\nverify:\n  commands:\n    - name: build\n      run: tsc --noEmit\n  testReport:\n    run: npx vitest run --reporter=junit --outputFile=junit.xml\n    report: junit.xml\n",
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        appChanges: [],
        warm: false,
      },
    };
    await new MockActivityEnvironment({ startToCloseTimeoutMs: 18 * 60_000 }).run((value: typeof input) => activities.proveAndPublishSetup(value), input);
    const parts = updates.find((update) => update.report !== undefined)?.report?.parts ?? [];
    expect(parts).toContainEqual({ kind: "verify", name: "build", passed: true, reason: null });
    expect(parts.find((part) => part.kind === "test-report")?.reason).toContain("too little time of the proof was left");
    expect(scripts.some((script) => script.includes("vitest"))).toBe(false);
  });
});

describe("prepareSetup (docs/specs/setup-speed-and-history.md)", () => {
  const ended = (patch: Partial<RepositorySetupRecord>): RepositorySetupRecord => ({
    ...setupRow,
    id: "setup-0",
    status: "unchanged",
    endedAt: new Date(0),
    report: { parts: [], observedHosts: [], deniedHosts: [], egressRecorded: true, fakes: [], appChanges: [] },
    ...patch,
  });
  const keyOf = async (world: World): Promise<string> => {
    const { activities, updates } = build("", world);
    await activities.prepareSetup({ setupId: "setup-1", temporalRunId: "run-1" });
    return updates.find((update) => update.inputKey !== undefined)!.inputKey!;
  };

  it("skips the session when the newest ended setup is unchanged with the same key, and copies its report", async () => {
    const key = await keyOf({});
    const { activities, updates, runs, sandbox } = build("", { latest: ended({ inputKey: key }) });
    expect(await activities.prepareSetup({ setupId: "setup-1", temporalRunId: "run-1" })).toEqual({ kind: "skipped" });
    expect(updates.at(-1)).toMatchObject({ status: "unchanged", skippedFromSetupId: "setup-0" });
    expect(runs).toEqual([]);
    expect(sandbox.calls).not.toContain("create");
  });

  it("names the setup that ran when the matched setup was itself skipped", async () => {
    const key = await keyOf({});
    const { activities, updates } = build("", { latest: ended({ id: "setup-5", inputKey: key, skippedFromSetupId: "setup-0" }) });
    await activities.prepareSetup({ setupId: "setup-1", temporalRunId: "run-1" });
    expect(updates.at(-1)).toMatchObject({ skippedFromSetupId: "setup-0" });
  });

  it("runs after a failed setup with the same key, because a failure can be transient", async () => {
    const key = await keyOf({});
    const { activities } = build("", { latest: ended({ status: "failed", inputKey: key }) });
    expect((await activities.prepareSetup({ setupId: "setup-1", temporalRunId: "run-1" })).kind).toBe("run");
  });

  it("changes the key when a test secret, the config or the instructions change", async () => {
    const base = await keyOf({});
    expect(await keyOf({ testSecrets: ["TMDB_API_KEY"] })).not.toBe(base);
    expect(await keyOf({ files: { ".factoree/config.yaml": "version: 1\n" } })).not.toBe(base);
    expect(await keyOf({ files: { "CLAUDE.md": "Run just test." } })).not.toBe(base);
    expect(await keyOf({})).toBe(base);
  });

  it("puts the first repository instruction file in the prompt, under the setup rules", async () => {
    const { session, prompts } = build("", { files: { "CLAUDE.md": "Run `just test` for the tests.", "CONTRIBUTING.md": "Open an issue first." } });
    await session();
    expect(prompts[0]).toContain("## Repository instructions");
    expect(prompts[0]).toContain("The repository's CLAUDE.md follows.");
    expect(prompts[0]).toContain("Run `just test` for the tests.");
    expect(prompts[0]).not.toContain("Open an issue first.");
  });

  it("tells the agent on a configured repository to run only the parts it changes", async () => {
    const previous = ended({
      status: "merged",
      report: {
        parts: [
          { kind: "bootstrap", name: "bootstrap", passed: true, reason: null },
          { kind: "verify", name: "test", passed: true, reason: null },
        ],
        observedHosts: [],
        deniedHosts: [],
        egressRecorded: true,
        fakes: [],
        appChanges: [],
      },
    });
    const { session, prompts } = build("", { previous, files: { ".factoree/config.yaml": "version: 1\n" } });
    await session();
    expect(prompts[0]).toContain("Run yourself only the parts you add or change");
    expect(prompts[0]).toContain("The previous setup proved these parts:\n- bootstrap\n- verify `test`");
  });
});

