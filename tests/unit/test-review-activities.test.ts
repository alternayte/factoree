import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestReviewActivities, type TestReviewActivityDependencies } from "~/activities/test-review.activities.js";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import type { NewTestProposal } from "~/domain/test-review/test-review.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";

/** docs/specs/test-review.md. The faults around a sandbox that nobody would see: the review just ends. */
describe("the activities of a test review", () => {
  let root = "";
  afterEach(async () => rm(root, { recursive: true, force: true }));

  const review = {
    id: "review-1",
    tenantId: "tenant-1",
    productId: "product-1",
    repositoryFullName: "acme/shop",
    status: "running",
    baseSha: "a".repeat(40),
    sandboxProviderId: null,
    costUsd: 0,
    deadlineAt: null,
    measurement: { command: { run: "test", report: "report.xml", source: "config" }, beforeMs: [100, 100, 100], counts: [{ a: 1 }], format: "junit", times: null, startedFrom: null },
  };

  const build = async (options: { evictedInPreparation?: boolean; failedPreparation?: Error; outcomes?: Array<{ outcome: string; costUsd: number }>; brokenProduct?: string }) => {
    root = await mkdtemp(join(tmpdir(), "test-review-activities-"));
    const sandbox = new LocalProcessSandbox({ rootDirectory: root });
    const costs: number[] = [];
    const budgets: number[] = [];
    const stored: NewTestProposal[] = [];
    let evictions = 0;
    const dependencies = {
      reviews: {
        find: () => Promise.resolve(review),
        update: () => Promise.resolve(),
        proposals: () => Promise.resolve([]),
        addProposals: (_id: string, proposals: NewTestProposal[]) => Promise.resolve(void stored.push(...proposals)),
        addCost: (_id: string, cost: number) => Promise.resolve(void costs.push(cost)),
        sandboxesOf: () => Promise.resolve([]),
        holdsSandbox: () => Promise.resolve(true),
        evictionsOf: () => Promise.resolve(evictions),
        testCommandTimes: (productId: string) =>
          productId === options.brokenProduct ? Promise.reject(new Error("the query failed")) : Promise.resolve([{ repositoryFullName: "acme/shop", durationsMs: Array.from({ length: 5 }, () => 600_000) }]),
        start: (input: { productId: string }) => Promise.resolve({ kind: "started", review: { id: `review-of-${input.productId}` } }),
      },
      retroSettings: { read: () => Promise.resolve({ runner: "opencode", model: "m", effort: null, costCapUsd: 5 }) },
      products: { findById: (_tenant: string, id: string) => Promise.resolve({ id, status: "active", automaticTestReviews: true, sandboxProviderIds: [], allowedDomains: [], runners: { retro: null }, models: { retro: null }, effort: { retro: null } }) },
      repositories: {
        findByFullName: () => Promise.resolve({ fullName: "acme/shop", productId: "product-1", githubInstallationId: "", absentSince: null, membership: "accepted" }),
        listByProduct: () => Promise.resolve([{ fullName: "acme/shop", tenantId: "tenant-1", absentSince: null, membership: "accepted" }]),
      },
      repositoryBaseUrl: () => Promise.resolve("https://github.com"),
      secrets: new MemorySecretStore(),
      sandbox,
      sandboxManager: {
        prepare: async () => {
          if (options.failedPreparation !== undefined) {
            if (options.evictedInPreparation === true) evictions += 1;
            throw options.failedPreparation;
          }
          const ref = await sandbox.create({ runId: "run", tenantId: "tenant-1", productId: "product-1" });
          const path = join(ref.workspacePath, "primary");
          await mkdir(path);
          await writeFile(join(path, "a.test.ts"), "original\n");
          for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base"]]) execFileSync("git", args, { cwd: path });
          return { ref, checkout: { primary: { path } }, verifyCommands: [], runtime: {}, warmSnapshotId: null };
        },
      },
      runners: {
        get: () => ({
          run: async (input: { maxBudgetUsd: number; workingDirectory: string; ref: { workspacePath: string } }) => {
            budgets.push(input.maxBudgetUsd);
            const { outcome, costUsd } = options.outcomes![budgets.length - 1]!;
            const output = join(input.ref.workspacePath, "test-review");
            if (outcome === "hung") {
              await writeFile(join(output, "half.patch"), "half");
              await writeFile(join(input.workingDirectory, "a.test.ts"), "half an experiment\n");
            } else {
              const diff = execFileSync("git", ["diff", "HEAD"], { cwd: input.workingDirectory, encoding: "utf8" });
              await writeFile(join(output, "proposals.json"), JSON.stringify({ proposals: [{ kind: "speed_up", title: `worktree: ${diff === "" ? "clean" : "dirty"}`, reason: "r", patchFile: "half.patch" }] }));
            }
            return { completed: outcome !== "hung", summary: "", outcome, usage: { costUsd } };
          },
        }),
      },
      redactor: new Redactor(),
      logger: createLogger({ level: "silent", redactor: new Redactor() }),
    } as unknown as TestReviewActivityDependencies;
    return { activities: createTestReviewActivities(dependencies), costs, budgets, stored };
  };

  it("waits for a slot when a run takes the sandbox during its preparation, and fails on any other fault", async () => {
    const failedPreparation = new Error("the sandbox does not exist");
    const taken = await build({ failedPreparation, evictedInPreparation: true });
    await expect(taken.activities.proposeTestChanges({ reviewId: "review-1" })).rejects.toMatchObject({ name: "SandboxSlotUnavailableError" });
    const broken = await build({ failedPreparation });
    await expect(broken.activities.proposeTestChanges({ reviewId: "review-1" })).rejects.toThrow("the sandbox does not exist");
  });

  it("starts a hung session once more with the budget that is left, from a clean start, and counts both costs", async () => {
    const { activities, costs, budgets, stored } = await build({ outcomes: [{ outcome: "hung", costUsd: 2 }, { outcome: "finished", costUsd: 1 }] });
    expect(await activities.proposeTestChanges({ reviewId: "review-1" })).toBeNull();
    expect(budgets).toEqual([5, 3]);
    expect(costs).toEqual([2, 1]);
    // The files of the hung session are no proposal of the second one.
    expect(stored).toMatchObject([{ title: "worktree: clean", dropReason: "The agent wrote no patch at half.patch." }]);
  });

  it("claims the reviews of the other products when one product fails", async () => {
    const { activities } = await build({ brokenProduct: "one" });
    expect(await activities.claimTestReviews({ tenantId: "tenant-1", retroId: "retro-1", productIds: ["one", "two"] })).toEqual(["review-of-two"]);
  });
});
