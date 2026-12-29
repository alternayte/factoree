import { describe, expect, it } from "vitest";
import { NetworkPolicyNotEnforcedError } from "~/domain/runs/sandbox.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { DEFAULT_PROJECT_DEFAULTS } from "~/domain/runs/project-runtime-config.js";
import { FakeSandbox } from "../support/fake-sandbox.js";
import type { Logger, LogFields } from "~/telemetry/logger.js";

const HEAD = "aaaabbbbccccddddeeeeffff0000111122223333";

const DEFAULT_CONFIG_YAML =
  "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nverify:\n  commands:\n    - name: test\n      run: npm test\n" +
  "sandbox:\n  allowedDomains:\n    - registry.npmjs.org\n";

const BOOTSTRAP_CONFIG_YAML =
  "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: npm ci\nverify:\n  commands:\n    - name: test\n      run: npm test\n" +
  "sandbox:\n  allowedDomains:\n    - registry.npmjs.org\n";

interface Scripted {
  matcher: RegExp;
  result: Partial<{ exitCode: number; stdout: string; stderr: string }>;
}

/**
 * Builds a `FakeSandbox` that serves `yaml` for `.factoree/config.yaml`, a fixed commit SHA for
 * `git rev-parse HEAD`, and every other command as a success, unless `overrides` matches first.
 */
const sandboxWithConfig = (
  yaml: string,
  overrides: Scripted[] = [],
  capabilities?: ConstructorParameters<typeof FakeSandbox>[0],
): FakeSandbox => {
  const sandbox = capabilities === undefined ? new FakeSandbox() : new FakeSandbox(capabilities);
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

/**
 * Wraps the `onExec` of a fake sandbox, so `ls` answers a directory listing and `cat` answers a
 * `SKILL.md`. Every other command falls through to the wrapped hook.
 */
const withSkillFiles = (
  sandbox: FakeSandbox,
  listings: Record<string, string[]>,
  files: Record<string, string>,
): FakeSandbox => {
  const base = sandbox.onExec;
  sandbox.onExec = (command) => {
    const last = command.args[command.args.length - 1] ?? "";
    if (command.file === "ls") {
      const entries = listings[last];
      if (entries === undefined) return { exitCode: 1, stdout: "", stderr: "no such directory" };
      return { exitCode: 0, stdout: `${entries.join("\n")}\n`, stderr: "" };
    }
    const body = files[last];
    if (command.file === "head" && body !== undefined) return { exitCode: 0, stdout: body, stderr: "" };
    return base === null ? { exitCode: 0, stdout: "", stderr: "" } : base(command);
  };
  return sandbox;
};

const input = {
  runId: "run-1",
  tenantId: "tenant-1",
  productId: "project-1",
  primary: { url: "https://github.com/acme/app.git", ref: "main" },
  references: [],
  defaults: { ...DEFAULT_PROJECT_DEFAULTS, allowedDomains: ["registry.npmjs.org"] },
};

describe("SandboxManager.prepare", () => {
  it("follows the SDD section 32 order: create, network policy, checkout, bootstrap, checkpoint", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    const order = sandbox.calls.filter(
      (call) => call === "create" || call === "applyNetworkPolicy" || call.startsWith("checkpoint"),
    );
    expect(order).toEqual([
      "create",
      "applyNetworkPolicy",
      "applyNetworkPolicy",
      "applyNetworkPolicy",
      "checkpoint:baseline",
    ]);
  });

  it("applies the network policy before it runs any command", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    const policyIndex = sandbox.calls.indexOf("applyNetworkPolicy");
    const firstExec = sandbox.calls.findIndex((call) => call.startsWith("exec:"));
    expect(policyIndex).toBeGreaterThanOrEqual(0);
    expect(policyIndex).toBeLessThan(firstExec);
  });

  it("creates the workspace directory after the policy and before the first clone", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    const policyIndex = sandbox.calls.indexOf("applyNetworkPolicy");
    const mkdirIndex = sandbox.commands.findIndex(
      (command) => command.file === "mkdir" && command.args.includes("/workspace"),
    );
    const cloneIndex = sandbox.commands.findIndex(
      (command) => command.file === "git" && command.args[0] === "clone",
    );
    expect(mkdirIndex).toBeGreaterThanOrEqual(0);
    expect(cloneIndex).toBeGreaterThan(mkdirIndex);
    // The applyNetworkPolicy call is not in `commands`, so compare against the raw call order.
    const mkdirCallIndex = sandbox.calls.indexOf("exec:mkdir");
    expect(mkdirCallIndex).toBeGreaterThan(policyIndex);
  });

  it("passes the configured allow list to the last network policy", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    expect(sandbox.policies.at(-1)).toEqual({ allowedDomains: ["registry.npmjs.org"] });
  });

  it("gives the ecosystem bootstrap hosts to the bootstrap phase only (repository-setup-and-services.md)", async () => {
    const yaml = BOOTSTRAP_CONFIG_YAML.replace(
      "bootstrap:\n  command: npm ci\n",
      "bootstrap:\n  command: npm ci\n  allowedDomains:\n    - api.nuget.org\n    - evil.example\n",
    );
    const sandbox = sandboxWithConfig(yaml);
    await new SandboxManager({ sandbox }).prepare(input);
    // Policy two holds the ecosystem host and refuses the host outside the ecosystem list.
    expect(sandbox.policies[1]!.allowedDomains).toContain("api.nuget.org");
    expect(sandbox.policies[1]!.allowedDomains).not.toContain("evil.example");
    // The agent policy is the repository allow list alone.
    expect(sandbox.policies.at(-1)).toEqual({ allowedDomains: ["registry.npmjs.org"] });
  });

  it("runs the bootstrap command in the primary worktree after the checkout", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    const bootstrap = sandbox.commands.find((command) =>
      command.args.some((argument) => argument.includes("npm ci")),
    );
    expect(bootstrap?.cwd).toBe("/workspace/primary");
    // A failing stage of a pipeline must fail the bootstrap, so `curl ... | bash` cannot report
    // success after a download that never happened.
    expect(bootstrap?.args.at(-1)).toContain("set -o pipefail");
  });

  it("skips bootstrap when the repository configures no bootstrap command", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    await manager.prepare(input);
    expect(sandbox.commands.some((command) => command.args.includes("npm ci"))).toBe(false);
  });

  it("fails the preparation when the bootstrap command fails", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML, [
      { matcher: /npm ci/, result: { exitCode: 1, stderr: "install failed" } },
    ]);
    const manager = new SandboxManager({ sandbox });
    await expect(manager.prepare(input)).rejects.toThrow(/install failed/);
  });

  it("reports a failed bootstrap command as a configuration fault", async () => {
    // SDD section 49. The command comes from the repository configuration, so a retry repeats it.
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML, [
      { matcher: /npm ci/, result: { exitCode: 1, stderr: "install failed" } },
    ]);
    const manager = new SandboxManager({ sandbox });
    await expect(manager.prepare(input)).rejects.toBeInstanceOf(RunConfigurationError);
  });

  it("destroys the sandbox when preparation fails, so no sandbox leaks", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, [
      { matcher: /clone/, result: { exitCode: 128, stderr: "clone failed" } },
    ]);
    const manager = new SandboxManager({ sandbox });
    await expect(manager.prepare(input)).rejects.toThrow(/clone failed/);
    expect(sandbox.destroyed).toHaveLength(1);
  });

  it("returns the sandbox reference, the base SHA, and the baseline checkpoint", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    const prepared = await manager.prepare(input);
    expect(prepared.ref.id).toContain("run-1");
    expect(prepared.checkout.primary.baseSha).toBe(HEAD);
    expect(prepared.baselineCheckpoint?.name).toBe("baseline");
  });

  it("refuses a sandbox that cannot enforce the network policy", async () => {
    const sandbox = new FakeSandbox({
      enforcesNetworkPolicy: false,
      supportsCheckpoints: true,
      supportsExposedServices: false,
      supportsCustomImage: false,
      supportsDocker: false, bindsCredentials: true,
    });
    const manager = new SandboxManager({ sandbox });
    await expect(manager.prepare(input)).rejects.toThrow(NetworkPolicyNotEnforcedError);
  });

  it("accepts an unenforced sandbox only when the caller opts in", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, [], {
      enforcesNetworkPolicy: false,
      supportsCheckpoints: true,
      supportsExposedServices: false,
      supportsCustomImage: false,
      supportsDocker: false, bindsCredentials: true,
    });
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    await expect(manager.prepare(input)).resolves.toBeDefined();
  });

  it("skips the checkpoint when the adapter does not support checkpoints", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML, [], {
      enforcesNetworkPolicy: true,
      supportsCheckpoints: false,
      supportsExposedServices: false,
      supportsCustomImage: false,
      supportsDocker: false, bindsCredentials: true,
    });
    const manager = new SandboxManager({ sandbox });
    const prepared = await manager.prepare(input);
    expect(prepared.baselineCheckpoint).toBeNull();
    expect(sandbox.checkpoints).toHaveLength(0);
  });

  it("gives two Runs two different sandbox identifiers", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    const first = await manager.prepare(input);
    const second = await manager.prepare({ ...input, runId: "run-2" });
    expect(first.ref.id).not.toBe(second.ref.id);
  });

  it("destroys the sandbox on release", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox });
    const prepared = await manager.prepare(input);
    await manager.release(prepared);
    expect(sandbox.destroyed).toContain(prepared.ref.id);
  });
});

describe("repository configuration and staged network policy", () => {
  const configYaml =
    "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nverify:\n  commands:\n    - name: test\n      run: npm test\n" +
    "sandbox:\n  allowedDomains:\n    - registry.npmjs.org\n";

  const sandboxServing = (yaml: string | null): FakeSandbox => {
    const sandbox = new FakeSandbox();
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "cat" && last.endsWith(".factoree/config.yaml")) {
        return yaml === null
          ? { exitCode: 1, stdout: "", stderr: "no such file" }
          : { exitCode: 0, stdout: yaml, stderr: "" };
      }
      if (command.file === "cat") return { exitCode: 1, stdout: "", stderr: "no such file" };
      if (command.file === "git" && command.args.includes("rev-parse")) {
        return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    return sandbox;
  };

  const prepare = (sandbox: FakeSandbox) =>
    new SandboxManager({ sandbox }).prepare({
      runId: "run-1",
      tenantId: "tenant-1",
      productId: "project-1",
      primary: { url: "https://git.test/owner/app.git", ref: "main" },
      references: [],
      defaults: { stagingRead: false, spriteRetentionHours: 24, allowedDomains: ["registry.npmjs.org"] },
    });

  it("applies three policies and never runs the agent under a wider one", async () => {
    const sandbox = sandboxServing(configYaml);
    const prepared = await prepare(sandbox);
    expect(sandbox.networkPolicies).toEqual([
      { allowedDomains: ["git.test"] },
      { allowedDomains: ["git.test", "registry.npmjs.org"] },
      { allowedDomains: ["registry.npmjs.org"] },
    ]);
    expect(prepared.runtime.allowedDomains).toEqual(["registry.npmjs.org"]);
    expect(prepared.verifyCommands).toEqual([{ name: "test", run: "npm test" }]);
  });

  describe("the browser tools of the self-check (proof-pack-and-visual-evidence.md)", () => {
    const previewYaml =
      `${configYaml}bootstrap:\n  command: npm ci\npreview:\n  enabled: true\n  command: npm start\n  readyUrl: http://localhost:3000/\n  timeoutSeconds: 60\n`;

    // The install finishes when the bootstrap runs, so the wait ends at once.
    const sandboxInstalling = (installExit: number): FakeSandbox => {
      const sandbox = sandboxServing(previewYaml);
      const serve = sandbox.onExec;
      const start = sandbox.startProcess.bind(sandbox);
      let install: string | null = null;
      sandbox.startProcess = async (ref, command) => {
        const started = await start(ref, command);
        install = started.id;
        return started;
      };
      sandbox.onExec = (command) => {
        if (install !== null && command.file === "sh" && (command.args.at(-1) ?? "").includes("npm ci")) {
          sandbox.finishProcess(install, { exitCode: installExit });
        }
        return serve === null ? { exitCode: 0, stdout: "", stderr: "" } : serve(command);
      };
      return sandbox;
    };

    const prepareWork = (sandbox: FakeSandbox, browserTools: boolean) =>
      new SandboxManager({ sandbox, installBrowserTools: true }).prepare({
        runId: "run-1",
        tenantId: "tenant-1",
        productId: "project-1",
        primary: { url: "https://git.test/owner/app.git", ref: "main" },
        references: [],
        defaults: { stagingRead: false, spriteRetentionHours: 24, allowedDomains: ["registry.npmjs.org"] },
        browserTools,
      });

    it("installs beside the bootstrap, and no agent runs with the install hosts", async () => {
      const sandbox = sandboxInstalling(0);
      const prepared = await prepareWork(sandbox, true);
      expect(prepared.selfCheckReady).toBe(true);
      expect(sandbox.networkPolicies[1]?.allowedDomains).toContain("storage.googleapis.com");
      expect(sandbox.networkPolicies.at(-1)).toEqual({ allowedDomains: ["registry.npmjs.org"] });
      expect(sandbox.calls.indexOf("startProcess:sh")).toBeLessThan(sandbox.calls.lastIndexOf("applyNetworkPolicy"));
    });

    it("gives a check sprite no browser tools and no install hosts", async () => {
      const sandbox = sandboxInstalling(0);
      const prepared = await prepareWork(sandbox, false);
      expect(prepared.selfCheckReady).toBe(false);
      expect(sandbox.calls).not.toContain("startProcess:sh");
      expect(sandbox.networkPolicies.flatMap((policy) => policy.allowedDomains)).not.toContain("storage.googleapis.com");
    });

    it("prepares the sprite with no self-check when the install fails", async () => {
      const prepared = await prepareWork(sandboxInstalling(1), true);
      expect(prepared.selfCheckReady).toBe(false);
    });
  });

  it("applies the last policy immediately before the baseline checkpoint", async () => {
    const sandbox = sandboxServing(configYaml);
    await prepare(sandbox);
    const ordered = sandbox.calls.filter(
      (call) => call === "applyNetworkPolicy" || call.startsWith("checkpoint"),
    );
    expect(ordered.at(-1)).toBe("checkpoint:baseline");
    expect(ordered.at(-2)).toBe("applyNetworkPolicy");
  });

  it("fails with a configuration error when the repository has no config file", async () => {
    await expect(prepare(sandboxServing(null))).rejects.toThrow(RunConfigurationError);
  });

  it("destroys the sandbox when the configuration is missing", async () => {
    const sandbox = sandboxServing(null);
    await expect(prepare(sandbox)).rejects.toThrow(RunConfigurationError);
    expect(sandbox.calls).toContain("destroy");
  });

  it("returns the repository instructions it found", async () => {
    const sandbox = new FakeSandbox();
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "git" && command.args.includes("rev-parse")) {
        return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
      }
      if (command.file !== "cat") return { exitCode: 0, stdout: "", stderr: "" };
      if (last.endsWith(".factoree/config.yaml")) return { exitCode: 0, stdout: configYaml, stderr: "" };
      if (last.endsWith("AGENTS.md")) return { exitCode: 0, stdout: "house rules\n", stderr: "" };
      return { exitCode: 1, stdout: "", stderr: "no such file" };
    };
    expect((await prepare(sandbox)).repositoryInstructions).toBe("house rules\n");
  });

  it("runs the bootstrap command between policy two and policy three", async () => {
    // Every other test in this block configures no bootstrap command, so the SDD section 32
    // order test filters the bootstrap exec out of its comparison array. This test proves the
    // bootstrap command itself runs strictly between the second and the third policy: after the
    // reference checkouts can reach the configured allow list, and before the Implementer runs
    // under the narrowed final policy.
    const bootstrapConfigYaml =
      "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: npm ci\nverify:\n  commands:\n    - name: test\n      run: npm test\n" +
      "sandbox:\n  allowedDomains:\n    - registry.npmjs.org\n";
    const sandbox = sandboxServing(bootstrapConfigYaml);
    await prepare(sandbox);
    const policyIndexes = sandbox.calls
      .map((call, index) => ({ call, index }))
      .filter((entry) => entry.call === "applyNetworkPolicy")
      .map((entry) => entry.index);
    expect(policyIndexes).toHaveLength(3);
    const bootstrapIndex = sandbox.calls.indexOf("exec:sh");
    expect(bootstrapIndex).toBeGreaterThan(-1);
    expect(bootstrapIndex).toBeGreaterThan(policyIndexes[1] ?? -1);
    expect(bootstrapIndex).toBeLessThan(policyIndexes[2] ?? -1);
  });

  it("joins a reference repository host into policy one and policy two, and drops it from policy three", async () => {
    // Every other test in this block passes no reference repository, so the host union of
    // policy two is exercised with one host only. This test adds a reference repository on a
    // host distinct from the primary one, and proves both hosts reach policy one and policy
    // two, and neither reaches policy three, which carries the configured allow list alone.
    const sandbox = sandboxServing(configYaml);
    await new SandboxManager({ sandbox }).prepare({
      runId: "run-1",
      tenantId: "tenant-1",
      productId: "project-1",
      primary: { url: "https://git.test/owner/app.git", ref: "main" },
      references: [{ url: "https://other.test/owner/design.git", ref: "main" }],
      defaults: { stagingRead: false, spriteRetentionHours: 24, allowedDomains: ["registry.npmjs.org"] },
    });
    expect(sandbox.networkPolicies).toEqual([
      { allowedDomains: ["git.test", "other.test"] },
      { allowedDomains: ["git.test", "other.test", "registry.npmjs.org"] },
      { allowedDomains: ["registry.npmjs.org"] },
    ]);
  });
});

describe("SandboxManager.prepare skills", () => {
  it("returns the discovered skill lines of the primary checkout", async () => {
    const sandbox = withSkillFiles(
      sandboxWithConfig(DEFAULT_CONFIG_YAML),
      { "/workspace/primary/.agents/skills": ["routes"] },
      {
        "/workspace/primary/.agents/skills/routes/SKILL.md":
          "---\nname: routes\ndescription: Add a route.\n---\n",
      },
    );
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    const prepared = await manager.prepare(input);
    expect(prepared.skills.some((line) => line.startsWith("routes — Add a route."))).toBe(true);
  });

  it("returns no skill line for a repository that defines none", async () => {
    const sandbox = withSkillFiles(sandboxWithConfig(DEFAULT_CONFIG_YAML), {}, {});
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    const prepared = await manager.prepare(input);
    expect(prepared.skills).toEqual([]);
  });

  it("checks out the organization skills repository when the Project names one", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    await manager.prepare({
      ...input,
      organizationSkills: { url: "https://git.acme.example/acme/skills.git", ref: "main" },
    });
    expect(sandbox.commands.some((command) => command.args.includes("/workspace/organization-skills"))).toBe(
      true,
    );
    // The first policy must already allow the skills host, because the checkout runs under it.
    expect(sandbox.networkPolicies[0]?.allowedDomains).toContain("git.acme.example");
  });

  it("returns the SHA of the organization skills checkout (SDD section 55)", async () => {
    // Two Runs a day apart can read two different skill sets. Without the SHA, no record shows
    // which set a Run read.
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    const prepared = await manager.prepare({
      ...input,
      organizationSkills: { url: "https://git.acme.example/acme/skills.git", ref: "main" },
    });
    expect(prepared.organizationSkillsSha).toBe(HEAD);
  });

  it("returns no SHA when the Project configures no organization skills repository", async () => {
    const sandbox = sandboxWithConfig(DEFAULT_CONFIG_YAML);
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true });
    const prepared = await manager.prepare(input);
    expect(prepared.organizationSkillsSha).toBeUndefined();
  });

  it("reports a failed skill directory read at debug level, through the logger given to SandboxManager", async () => {
    const events: { level: string; message: string; fields: LogFields | undefined }[] = [];
    const recordingLogger: Logger = {
      debug: (message, fields) => events.push({ level: "debug", message, fields }),
      info: () => {},
      warn: () => {},
      error: () => {},
      child: () => recordingLogger,
    };
    // No listing is scripted for the skill directory, so `ls` answers a non-zero exit code and
    // the read counts as an unexpected failure worth one debug line.
    const sandbox = withSkillFiles(sandboxWithConfig(DEFAULT_CONFIG_YAML), {}, {});
    const manager = new SandboxManager({ sandbox, allowUnenforcedNetwork: true, logger: recordingLogger });
    await manager.prepare(input);
    expect(events.some((entry) => entry.message === "skill directory listing failed")).toBe(true);
  });
});

describe("SandboxManager.prepare, the runtime folder of the sandbox user", () => {
  // DI-21.728. XDG_RUNTIME_DIR names it in every command, and .NET fails when it is not there.
  it("exists before the bootstrap, also in a repository with no services", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML);
    const create = sandbox.create.bind(sandbox);
    sandbox.create = async (request) => ({ ...(await create(request)), workspacePath: "/home/agent/workspace" });
    await new SandboxManager({ sandbox }).prepare(input).catch(() => undefined);
    const made = sandbox.commands.find((command) => command.file === "mkdir" && command.args.includes("/home/agent/workspace"));
    expect(made?.args).toContain("/home/agent/.docker/run");
  });
});

describe("SandboxManager.prepare, a bootstrap that fails inside a pipeline", () => {
  it("fails the Run and reports the output of both streams", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML);
    const onExec = sandbox.onExec;
    sandbox.onExec = (command) =>
      command.args.some((argument) => argument.includes("npm ci"))
        ? { exitCode: 6, stdout: "Installing opencode", stderr: "curl: (6) Could not resolve host" }
        : (onExec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" });
    const manager = new SandboxManager({ sandbox });

    await expect(manager.prepare(input)).rejects.toThrow(
      /the bootstrap command failed with exit code 6: curl: \(6\) Could not resolve host \| Installing opencode/,
    );
  });

  it("says so plainly when the command wrote nothing", async () => {
    const sandbox = sandboxWithConfig(BOOTSTRAP_CONFIG_YAML);
    const onExec = sandbox.onExec;
    sandbox.onExec = (command) =>
      command.args.some((argument) => argument.includes("npm ci"))
        ? { exitCode: 1, stdout: "", stderr: "" }
        : (onExec?.(command) ?? { exitCode: 0, stdout: "", stderr: "" });
    const manager = new SandboxManager({ sandbox });

    await expect(manager.prepare(input)).rejects.toThrow(/the command wrote no output/);
  });
});

describe("SandboxManager.prepare, a change set (docs/specs/change-sets.md)", () => {
  const API_YAML =
    "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: npm ci\n" +
    "services:\n  compose: compose.yaml\nverify:\n  commands:\n    - name: test\n      run: npm test\nrepair:\n  maxAttempts: 1\n" +
    "sandbox:\n  allowedDomains:\n    - registry.npmjs.org\n";
  const WEB_YAML =
    "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\nbootstrap:\n  command: dotnet restore\n" +
    "verify:\n  commands:\n    - name: test\n      run: dotnet test\npreview:\n  enabled: true\n  command: npm start\n  readyUrl: http://localhost:3000\n  timeoutSeconds: 60\n" +
    "sandbox:\n  allowedDomains:\n    - api.nuget.org\n";

  it("checks out each target in its own folder with its own configuration", async () => {
    const sandbox = new FakeSandbox({
      enforcesNetworkPolicy: true,
      supportsCheckpoints: true,
      supportsExposedServices: true,
      supportsCustomImage: false,
      supportsDocker: true,
      bindsCredentials: true,
    });
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "cat" && last === "/workspace/targets/acme/api/.factoree/config.yaml") return { exitCode: 0, stdout: API_YAML, stderr: "" };
      if (command.file === "cat" && last === "/workspace/targets/acme/web/.factoree/config.yaml") return { exitCode: 0, stdout: WEB_YAML, stderr: "" };
      if (command.file === "cat") return { exitCode: 1, stdout: "", stderr: "no such file" };
      if (command.file === "git" && command.args.includes("rev-parse")) return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const manager = new SandboxManager({ sandbox });
    const prepared = await manager.prepare({
      ...input,
      defaults: { ...DEFAULT_PROJECT_DEFAULTS, allowedDomains: ["registry.npmjs.org", "api.nuget.org"] },
      primary: { url: "https://github.com/acme/api.git", ref: HEAD },
      targets: [
        { repository: "acme/api", url: "https://github.com/acme/api.git", ref: HEAD },
        { repository: "acme/web", url: "https://github.com/acme/web.git", ref: HEAD },
      ],
    });

    expect(prepared.targets.map((target) => target.checkout.path)).toEqual(["/workspace/targets/acme/api", "/workspace/targets/acme/web"]);
    expect(sandbox.commands.some((command) => command.args.includes("/workspace/primary"))).toBe(false);
    // User validation runs in the target with the preview.
    expect(prepared.checkout.primary.path).toBe("/workspace/targets/acme/web");
    expect(prepared.preview?.readyUrl).toBe("http://localhost:3000");
    // Each bootstrap runs in its own target, with the mise configuration of that target.
    const bootstraps = sandbox.commands.filter((command) => command.file === "sh" && /npm ci|dotnet restore/.test(command.args[1] ?? ""));
    expect(bootstraps.map((command) => [command.cwd, command.env?.MISE_CONFIG_FILE])).toEqual([
      ["/workspace/targets/acme/api", "/workspace/targets/acme/api/.factoree/mise.toml"],
      ["/workspace/targets/acme/web", "/workspace/targets/acme/web/.factoree/mise.toml"],
    ]);
    // Each stack runs as its own compose project.
    const compose = sandbox.commands.find((command) => command.file === "docker" && command.args.includes("up"));
    expect(compose?.args.slice(0, 3)).toEqual(["compose", "-p", "acme-api"]);
    // The union of the allow lists, and the smallest repair budget.
    expect(sandbox.policies.at(-1)?.allowedDomains).toEqual(["api.nuget.org", "registry.npmjs.org"]);
    expect(prepared.runtime.repairMaxAttempts).toBe(1);
    // Each verify command runs in its own target, named after it.
    expect(prepared.verifyCommands).toEqual([
      expect.objectContaining({ name: "acme/api: test", run: "npm test", workingDirectory: "/workspace/targets/acme/api" }),
      expect.objectContaining({ name: "acme/web: test", run: "dotnet test", workingDirectory: "/workspace/targets/acme/web" }),
    ]);
  });

  it("runs one stack at a time in a check sprite, and wires the consumer whose fake names the provider (DI-21.145, DI-21.146)", async () => {
    const API = API_YAML + "preview:\n  enabled: true\n  command: npm start\n  readyUrl: http://localhost:5000/\n  timeoutSeconds: 60\n";
    const WEB = WEB_YAML + "services:\n  compose: compose.yaml\n";
    const sandbox = new FakeSandbox({
      enforcesNetworkPolicy: true,
      supportsCheckpoints: true,
      supportsExposedServices: true,
      supportsCustomImage: false,
      supportsDocker: true,
      bindsCredentials: true,
    });
    sandbox.onExec = (command) => {
      const last = command.args[command.args.length - 1] ?? "";
      if (command.file === "cat" && last === "/workspace/targets/acme/api/.factoree/config.yaml") return { exitCode: 0, stdout: API, stderr: "" };
      if (command.file === "cat" && last === "/workspace/targets/acme/web/.factoree/config.yaml") return { exitCode: 0, stdout: WEB, stderr: "" };
      if (command.file === "cat") return { exitCode: 1, stdout: "", stderr: "no such file" };
      if (command.file === "git" && command.args.includes("rev-parse")) return { exitCode: 0, stdout: `${HEAD}\n`, stderr: "" };
      if (command.file === "docker" && command.args.includes("config") && command.cwd === "/workspace/targets/acme/web") {
        const services = { "api-fake": { labels: { "factoree.fake": "Acme API", "factoree.fake.repository": "acme/api" }, ports: [{ target: 8080, published: "4010" }] } };
        return { exitCode: 0, stdout: JSON.stringify({ services }), stderr: "" };
      }
      if (command.file === "docker" && command.args.includes("config")) return { exitCode: 0, stdout: JSON.stringify({ services: {} }), stderr: "" };
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const prepared = await new SandboxManager({ sandbox }).prepare(
      {
        ...input,
        defaults: { ...DEFAULT_PROJECT_DEFAULTS, allowedDomains: ["registry.npmjs.org", "api.nuget.org"] },
        primary: { url: "https://github.com/acme/api.git", ref: HEAD },
        targets: [
          { repository: "acme/api", url: "https://github.com/acme/api.git", ref: HEAD },
          { repository: "acme/web", url: "https://github.com/acme/web.git", ref: HEAD },
        ],
      },
      () => Promise.resolve(),
    );

    const steps = sandbox.commands
      .filter((command) => (command.file === "docker" && (command.args.includes("up") || command.args.includes("stop"))) || (command.file === "sh" && /npm ci|dotnet restore/.test(command.args[1] ?? "")))
      .map((command) => `${command.cwd ?? ""} ${command.file === "docker" ? (command.args.includes("up") ? "up" : "stop") : "bootstrap"}`);
    expect(steps).toEqual([
      "/workspace/targets/acme/api up",
      "/workspace/targets/acme/api bootstrap",
      "/workspace/targets/acme/api stop",
      "/workspace/targets/acme/web up",
      "/workspace/targets/acme/web bootstrap",
      "/workspace/targets/acme/web stop",
    ]);
    expect(prepared.setCheck?.pairs).toEqual([{ provider: "acme/api", consumer: "acme/web", fake: "api-fake", ports: [4010] }]);
    expect(prepared.setCheck?.targets.map((target) => [target.repository, target.verifyCommands.map((command) => command.name)])).toEqual([
      ["acme/api", ["acme/api: test"]],
      ["acme/web", ["acme/web: test"]],
    ]);
  });
});

