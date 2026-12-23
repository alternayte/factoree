import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { PrFollowUpInput } from "~/domain/pull-requests/pr-follow-up.js";
import { HOST_CREDENTIAL_REFUSED_MARK, MERGE_PREPARATION_MARK, RunConfigurationError } from "~/domain/runs/run-configuration-error.js";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

const harness = createWorkflowHarness(() => environment);

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
});

afterAll(async () => {
  await environment.teardown();
});

/** A PR follow-up run that finishes a bring-current update whose merge conflicts in a lockfile. */
const conflictFollowUp: PrFollowUpInput = {
  pullRequestId: "pull-request-1",
  repositoryId: "repository-1",
  repositoryFullName: "acme/primary",
  number: 7,
  url: "https://github.com/acme/primary/pull/7",
  headBranch: "factoree/run-1",
  headSha: "f".repeat(40),
  baseSha: "a".repeat(40),
  baseBranch: "main",
  contractRevision: 2,
  trigger: "base",
  reviewer: null,
  reviewerLogin: null,
  findings: [],
  omittedFindings: 0,
  baseUpdate: { previousBaseSha: "9".repeat(40), conflicts: ["package-lock.json", "app/config.test.ts"], failure: null },
};

/** Issue #154, DI-21.301 and DI-21.303. */
describe("a bring-current conflict follow-up", () => {
  it("gives the implementer the conflicted files and the install command of the work sprite", async () => {
    const runId = "run-conflict-prompt";
    harness.mergeConflictsOf.set(runId, [
      { repository: "acme/primary", path: "/workspace/primary", files: ["package-lock.json", "app/config.test.ts"], bootstrapCommand: "mise install && npm ci" },
    ]);

    await harness.runWorker(async () => (await harness.start("conflict-prompt", { prFollowUp: conflictFollowUp })).result());

    const first = harness.implementCalls.find((entry) => entry.runId === runId);
    expect(first?.mergeConflicts).toEqual([
      { repository: "acme/primary", path: "/workspace/primary", files: ["package-lock.json", "app/config.test.ts"], bootstrapCommand: "mise install && npm ci" },
    ]);
    expect(first?.repairFindings).toContain("The merge of the new base conflicts in package-lock.json. Resolve the conflict in it.");
  });

  it("ends MERGE_CONFLICT_UNPREPARED, naming the conflicted files, when the merge cannot be prepared", async () => {
    const runId = "run-conflict-unprepared";
    harness.prepareFailures.set(runId, () => new RunConfigurationError(`${MERGE_PREPARATION_MARK} the command "git apply" failed with exit code 1: corrupt patch`));

    const result = await harness.runWorker(async () => (await harness.start("conflict-unprepared", { prFollowUp: conflictFollowUp })).result());

    expect(result.status).toBe("FAILED");
    const completion = harness.completions.filter((entry) => entry.runId === runId).at(-1);
    expect(completion?.failureReason).toBe("MERGE_CONFLICT_UNPREPARED");
    expect(completion?.failureMessage).toContain("could not prepare the conflicted merge of main into https://github.com/acme/primary/pull/7");
    expect(completion?.failureMessage).toContain("package-lock.json, app/config.test.ts");
    expect(completion?.failureMessage).not.toContain("Repair the repository reference");
    expect(harness.implementCalls.filter((entry) => entry.runId === runId)).toEqual([]);
  });

  it("ends CONFIGURATION_INVALID with the configuration message when the bootstrap of the head fails (DI-21.307)", async () => {
    const runId = "run-conflict-bootstrap";
    harness.configurationFaults.add(runId);

    const result = await harness.runWorker(async () => (await harness.start("conflict-bootstrap", { prFollowUp: conflictFollowUp })).result());

    expect(result.status).toBe("FAILED_CONFIGURATION");
    const completion = harness.completions.filter((entry) => entry.runId === runId).at(-1);
    expect(completion?.failureReason).toBe("CONFIGURATION_INVALID");
    expect(completion?.failureMessage).toContain("Repair the repository reference");
  });

  it("ends HOST_CREDENTIAL_REFUSED, for a follow-up and a new run, with no recovery run (GitHub issue 238)", async () => {
    const refusal = `${HOST_CREDENTIAL_REFUSED_MARK} nuget.pkg.github.com refused the host credential of this product, so the bootstrap command failed with exit code 1.`;
    for (const [name, input] of [["credential-follow-up", { prFollowUp: conflictFollowUp }], ["credential-new-run", {}]] as const) {
      const runId = `run-${name}`;
      harness.prepareFailures.set(runId, () => new RunConfigurationError(refusal));
      harness.recoveryPlans.add(runId);

      const result = await harness.runWorker(async () => (await harness.start(name, input)).result());

      expect(result.status).toBe("FAILED");
      const completion = harness.completions.filter((entry) => entry.runId === runId).at(-1);
      expect(completion?.failureReason).toBe("HOST_CREDENTIAL_REFUSED");
      expect(completion?.failureMessage).toContain(refusal);
      expect(completion?.failureMessage).not.toContain("Run configuration is invalid");
      expect(harness.recoveryPlanCalls.filter((entry) => entry.runId === runId)).toEqual([]);
      expect(harness.prepared.filter((entry) => entry.runId === runId)).toHaveLength(1);
    }
  });

  it("gives the merge conflicts to the first implementer attempt only (DI-21.309)", async () => {
    const runId = "run-conflict-repair";
    harness.mergeConflictsOf.set(runId, [{ repository: "acme/primary", path: "/workspace/primary", files: ["package-lock.json"], bootstrapCommand: "npm ci" }]);
    harness.verifyOutcomes.set(runId, (attempt: number) => attempt > 1);

    await harness.runWorker(async () => (await harness.start("conflict-repair", { prFollowUp: conflictFollowUp })).result());

    const calls = harness.implementCalls.filter((entry) => entry.runId === runId);
    expect(calls.length).toBeGreaterThan(1);
    expect(calls[0]?.mergeConflicts).toHaveLength(1);
    expect(calls[1]?.mergeConflicts).toBeUndefined();
  });
});
