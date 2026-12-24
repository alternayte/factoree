import { CLAUDE_CREDENTIAL_NAMES, hasClaudeCredential, resolveRole, type ResolvedRoleSettings } from "~/domain/products/agent-settings.js";
import type { ModelCatalogService } from "~/domain/products/model-catalog-service.js";
import type { ProductRecord } from "~/domain/products/product-registry.js";
import { loadRunnerEnvironment } from "~/domain/products/runner-credentials.js";
import { refuterRoleOf } from "~/domain/qa-sweep/refuter-model.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import { sessionModelHost } from "~/domain/products/session-model-host.js";
import { buildActionPolicy } from "~/domain/policy/action-policy.js";
import type { AgentRunInput, AgentRunnerRegistry, AgentRunResult } from "~/domain/runs/agent-runner.js";
import type { BackgroundLeases } from "~/domain/runs/background-sandbox.js";
import type { BackgroundSessionRole } from "~/domain/runs/agent-session.js";
import type { SandboxProviderSelector } from "~/domain/runs/provider-selection.js";
import { SandboxSlotUnavailableError } from "~/domain/runs/sandbox-slot-error.js";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import { DEFAULT_WORKSPACE_PATH } from "~/domain/runs/sprite-reaper.js";
import { sealSandbox } from "~/domain/runs/system-packages.js";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";

export interface BackgroundSessionDependencies {
  leases: BackgroundLeases;
  sandbox: Sandbox;
  providerSelector?: SandboxProviderSelector | undefined;
  runners: AgentRunnerRegistry;
  modelCatalog: Pick<ModelCatalogService, "current">;
  secrets: SecretStore;
  redactor: Redactor;
  logger: Logger;
}

/** Below this a session cannot start: the CLI refuses a smaller spend limit. */
export const MIN_SESSION_USD = 0.05;
const HANG_RETRY_MIN_MS = 5 * 60_000;
const ARCHIVE_CHUNK = 512 * 1024;
export const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
const MAX_RESULT_BYTES = 200_000;

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const destroySandboxes = async (dependencies: Pick<BackgroundSessionDependencies, "sandbox" | "logger">, sandboxes: ReadonlyArray<{ adapter: string; sandboxId: string }>): Promise<void> => {
  for (const { adapter, sandboxId } of sandboxes) {
    await dependencies.sandbox.destroy({ id: sandboxId, adapter, workspacePath: DEFAULT_WORKSPACE_PATH }).catch((error: unknown) => {
      // The lease keeps the mark of the failed delete, and the reaper tries again.
      dependencies.logger.warn("a sandbox of background work was not deleted", { sprite_id: sandboxId, adapter, error: messageOf(error) });
    });
  }
};

export interface SessionSetup {
  role: ResolvedRoleSettings;
  environment: Record<string, string>;
  /** The one host that the session itself reaches. */
  modelHost: string;
}

/** The runner, the credential and the model host of one role, or the reason that no session can start. */
export const sessionSetupOf = async (dependencies: Pick<BackgroundSessionDependencies, "secrets" | "modelCatalog">, product: ProductRecord, name: BackgroundSessionRole): Promise<SessionSetup | { problem: string }> => {
  const environment = await loadRunnerEnvironment(dependencies.secrets, product.tenantId, product.id);
  const role = name === "refuter" ? refuterRoleOf(product, environment, (await dependencies.modelCatalog.current())?.raw ?? null) : resolveRole(product, name);
  if (role.runner === "claude" && !hasClaudeCredential(environment)) {
    return { problem: `The ${name} runs on Claude Code, and the product holds no Anthropic credential. Add ${CLAUDE_CREDENTIAL_NAMES.join(" or ")} as a runner credential on the product page.` };
  }
  const modelHost = sessionModelHost(role, environment, role.runner === "opencode" ? ((await dependencies.modelCatalog.current())?.raw ?? null) : null);
  if (modelHost === null) {
    return { problem: `Factoree does not know the host of the ${name}'s model, and the session may reach no other host. Set a model for the ${name} on the product page.` };
  }
  return { role, environment, modelHost };
};

/** Runs one session, and once more when it hung and time and budget are left. */
export const runWithHangRetry = async (
  dependencies: Pick<BackgroundSessionDependencies, "runners" | "logger">,
  input: Omit<AgentRunInput, "maxBudgetUsd" | "environment" | "actionPolicy"> & {
    runner: string;
    role: BackgroundSessionRole;
    maxBudgetUsd: number;
    addCost: (costUsd: number) => Promise<void>;
    /** Clears what the hung session wrote. */
    clear: () => Promise<void>;
  },
): Promise<AgentRunResult> => {
  const { runner, addCost, clear, maxBudgetUsd, ...session } = input;
  const start = async (budget: number): Promise<AgentRunResult> => {
    const result = await dependencies.runners.get(runner).run({ ...session, maxBudgetUsd: budget, environment: {}, actionPolicy: buildActionPolicy({ role: session.role }) });
    if (result.usage?.costUsd != null) await addCost(result.usage.costUsd);
    return result;
  };
  const first = await start(maxBudgetUsd);
  const left = maxBudgetUsd - (first.usage?.costUsd ?? 0);
  if (first.outcome !== "hung" || session.deadline - Date.now() < HANG_RETRY_MIN_MS || left < MIN_SESSION_USD) return first;
  dependencies.logger.warn(`the ${session.role} session hung, so Factoree starts it once more`, { run_id: session.runId });
  await clear();
  return start(left);
};

/** What a session said when it did not finish, for the reason that a person reads. */
export const unfinishedNote = (redactor: Redactor, result: AgentRunResult): string =>
  result.completed ? "" : ` The session ended as ${result.outcome}: ${redactor.redactText(result.summary.trim()).slice(0, 500)}`;

/** One file that Factoree gives a session, as text or as the base64 of its bytes. */
export type SessionFile = { name: string; text: string } | { name: string; base64: string };

export interface SourceSessionInput {
  runId: string;
  role: BackgroundSessionRole;
  tenantId: string;
  productId: string;
  product: Pick<ProductRecord, "sandboxProviderIds">;
  setup: SessionSetup;
  /** The files of the commit as a tar.gz. */
  archive: Buffer;
  /** The folder of `files`, beside the source. */
  folder: string;
  files: readonly SessionFile[];
  prompt: (paths: { sourceDirectory: string; fileDirectory: string; resultPath: string }) => string;
  promptVersion: string;
  maxBudgetUsd: number;
  /** In epoch milliseconds. */
  deadline: number;
  addCost: (costUsd: number) => Promise<void>;
}

/**
 * DI-21.603. One session that reads the source of a commit and writes one JSON file. Its sandbox holds
 * the files of the commit and the files of Factoree, no bootstrap, no checkout credential and no
 * product secret except the runner credential, and it reaches the host of the model only. `taken`: a
 * run took the sandbox, so the session is gone.
 */
export const runSourceSession = async (dependencies: BackgroundSessionDependencies, input: SourceSessionInput): Promise<{ kind: "result"; text: string } | { kind: "ended"; reason: string } | "taken"> => {
  const { sandbox, redactor, leases } = dependencies;
  const { runId, tenantId, productId, role } = input;
  // A worker that stopped in an earlier attempt left its sandbox.
  await destroySandboxes(dependencies, await leases.sandboxesOf(runId));
  let view = sandbox;
  if (dependencies.providerSelector !== undefined && sandbox.forProvider !== undefined) {
    const providerId = await dependencies.providerSelector.selectForSetup({ runId, tenantId, allowedProviderIds: input.product.sandboxProviderIds, repositoryUrl: null, needsDocker: false, minimum: null });
    view = await sandbox.forProvider(providerId);
  }
  const ref: SandboxRef = await view.create({ runId, tenantId, productId });
  let started = false;
  try {
    await sealSandbox(view, ref);
    sandbox.attachEnvironment(ref, input.setup.environment);
    await sandbox.applyNetworkPolicy(ref, { allowedDomains: [input.setup.modelHost] });
    const root = `${ref.workspacePath}/${role}`;
    const sourceDirectory = `${root}/source`;
    const fileDirectory = `${root}/${input.folder}`;
    const output = `${root}/output`;
    const run = async (file: string, args: string[], what: string): Promise<void> => {
      const answer = await sandbox.exec(ref, { file, args, cwd: "/" });
      if (answer.exitCode !== 0) throw new Error(`${what}: ${redactor.redactText(answer.stderr).slice(0, 300)}`);
    };
    await run("mkdir", ["-p", sourceDirectory, fileDirectory, output, `${root}/archive`], "the folders of the session were not created");
    const encoded = input.archive.toString("base64");
    for (let at = 0, part = 0; at < encoded.length; at += ARCHIVE_CHUNK, part += 1) {
      await sandbox.writeFile(ref, `${root}/archive/part-${String(part).padStart(5, "0")}`, encoded.slice(at, at + ARCHIVE_CHUNK));
    }
    await run(
      "sh",
      ["-c", `cat "${root}"/archive/part-* | base64 -d | tar -xz -C "${sourceDirectory}" && rm -rf "${root}/archive" && chmod -R a-w "${sourceDirectory}"`],
      "the files of the repository did not unpack in the sandbox",
    );
    for (const file of input.files) {
      const path = `${fileDirectory}/${file.name}`;
      if ("text" in file) {
        await sandbox.writeFile(ref, path, file.text);
        continue;
      }
      await sandbox.writeFile(ref, `${path}.base64`, file.base64);
      await run("sh", ["-c", 'base64 -d "$0.base64" > "$0" && rm -f "$0.base64"', path], "a file of the session was not written");
    }
    const resultPath = `${output}/result.json`;
    started = true;
    const result = await runWithHangRetry(dependencies, {
      runner: input.setup.role.runner,
      runId,
      tenantId,
      role,
      sandbox,
      ref,
      workingDirectory: root,
      prompt: input.prompt({ sourceDirectory, fileDirectory, resultPath }),
      promptVersion: input.promptVersion,
      deadline: input.deadline,
      maxBudgetUsd: input.maxBudgetUsd,
      addCost: input.addCost,
      clear: () => run("sh", ["-c", 'rm -rf -- "$0" && mkdir -p -- "$0"', output], "the output folder was not cleared"),
    });
    if (!(await leases.holdsSandbox(ref.adapter, ref.id))) return "taken";
    const read = await sandbox.exec(ref, { file: "head", args: ["-c", String(MAX_RESULT_BYTES + 1), "--", resultPath], cwd: "/", isolated: true });
    if (read.exitCode !== 0) return { kind: "ended", reason: `The ${role} wrote no result.${unfinishedNote(redactor, result)}` };
    if (read.stdout.length > MAX_RESULT_BYTES) return { kind: "ended", reason: `The result of the ${role} is too large.` };
    return { kind: "result", text: read.stdout };
  } catch (failure) {
    if (!(await leases.holdsSandbox(ref.adapter, ref.id))) {
      if (started) return "taken";
      throw new SandboxSlotUnavailableError(`a run took the sandbox slot of the ${role}`);
    }
    throw failure;
  } finally {
    await destroySandboxes(dependencies, [{ adapter: ref.adapter, sandboxId: ref.id }]);
  }
};
