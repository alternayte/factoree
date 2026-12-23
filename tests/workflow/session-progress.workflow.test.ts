import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { createWorkflowHarness } from "./support/harness.js";

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await environment?.teardown();
});

/** Issue 242, DI-21.571. Linear marks an agent session stale after about 30 minutes with no activity. */
describe("the progress posts of a long agent session", () => {
  it("posts every 15 minutes while the session runs, and stops when it ends", async () => {
    const harness = createWorkflowHarness(() => environment);
    // The test server skips no time while an activity runs, and it does while one waits for its next
    // attempt. The workflow sees one open activity of 40 minutes either way.
    const implement = harness.activities.implement;
    let attempts = 0;
    harness.activities.implement = async (input) => {
      attempts += 1;
      if (attempts === 1) throw ApplicationFailure.create({ message: "the worker went away", nextRetryDelay: "40 minutes" });
      return await implement(input);
    };

    const result = await harness.runWorker(async () => (await harness.start("long-session", { maxRunMinutes: 240 })).result());

    expect(result.status).toBe("READY_FOR_HUMAN");
    expect(attempts).toBe(2);
    expect(harness.postedProgress.filter((line) => / minutes$/.test(line))).toEqual(["implementer 15 minutes", "implementer 30 minutes"]);
  }, 60_000);
});
