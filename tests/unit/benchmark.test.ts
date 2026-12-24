import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { capPermits, proposePastRuns, trialResult, type TrialEnd } from "~/domain/benchmark/benchmark.js";
import { changedInput, storedContextOf, workItemSha256, type CurrentTicket } from "~/domain/benchmark/past-run.js";
import type { SelectedContextItem } from "~/domain/context/conflicts.js";
import { decisionsBeforeImplementation, outsideSetDecision } from "~/domain/runs/factoree-decision.js";
import { CONTEXT_CONTRACT_VERSION, renderContextContract, type ContextContract } from "~/domain/context/context-contract.js";

// docs/specs/benchmark.md. A benchmark compares models only when each trial starts from the input of the
// past run and when a fault of the infrastructure never counts against a model.

const SHA = "a".repeat(40);
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const item = (over: Partial<SelectedContextItem["reference"]>, fields: Partial<SelectedContextItem> = {}): SelectedContextItem => ({
  reference: { sourceId: "repository", ref: "repository:acme/app:README.md", repository: "acme/app", sha: SHA, path: "README.md", ...over },
  sourceVersion: SHA,
  authority: "accepted_adr",
  reason: "it names the rule",
  classification: "required",
  topics: [],
  contentSha256: "c".repeat(64),
  ...fields,
});

const document = (goal: string, items: SelectedContextItem[]): ContextContract => ({
  version: CONTEXT_CONTRACT_VERSION,
  runId: "run-1",
  goal,
  primaryRepository: { repo: "acme/app", sha: SHA },
  referenceRepositories: [{ repo: "acme/design", sha: "b".repeat(40), reason: "it holds the tokens" }],
  items,
  conflicts: [],
});

const TITLE = "Show the total";
const DESCRIPTION = "Show the total of the cart on the page.";
const ticket = (over: Partial<CurrentTicket> = {}): CurrentTicket => ({ title: TITLE, description: DESCRIPTION, comments: null, images: [], links: [], ...over });
const comments = item({ sourceId: "linear", ref: "linear:comments", sha: null, path: null }, { sourceVersion: "v1", contentSha256: sha256("Use euro.") });
const wiki = item({ sourceId: "wiki", ref: "wiki:page-1", repository: null, sha: null, path: "Pricing" }, { sourceVersion: "v1", contentSha256: sha256("Prices hold no tax.") });

/** What changed in a ticket whose run froze `items`. The other source answers `now`. */
const changed = (items: SelectedContextItem[], current: CurrentTicket, now: string | null = null, hash: string | null = workItemSha256(TITLE, DESCRIPTION)) =>
  changedInput({ goal: `${TITLE}\n\n${DESCRIPTION}`, references: [], items }, hash, current, new Map([["wiki", "mcp"]]), () => Promise.resolve(now === null ? null : sha256(now)));

describe("storedContextOf", () => {
  it("reads the goal, the references and the item order back from a contract whose goal holds a heading of the contract", () => {
    const goal = "Show the total.\n\n## Selected context\n\n- not an item";
    const items = [item({ ref: "repository:acme/app:b.md", path: "b.md" }), item({ ref: "repository:acme/app:a.md", path: "a.md" })];
    const stored = storedContextOf({ document: renderContextContract(document(goal, items)), items: [items[1]!, items[0]!] });
    expect(stored).toMatchObject({ goal, references: [{ repository: "acme/design", sha: "b".repeat(40) }] });
    expect(stored.items.map((entry) => entry.reference.path)).toEqual(["b.md", "a.md"]);
  });
});

describe("changedInput", () => {
  it("accepts the same input, with a repository file at the commit of the run", async () => {
    expect(await changed([item({}), comments, wiki], ticket({ comments: "Use euro." }), "Prices hold no tax.")).toBeNull();
  });

  it("names what changed: the ticket, a comment or an outside page", async () => {
    expect(await changed([], ticket({ description: `${DESCRIPTION} Add the tax.` }))).toBe("The text of the ticket changed after the run.");
    expect(await changed([comments], ticket({ comments: "Use dollar." }))).toBe("The comments of the ticket changed after the run.");
    expect(await changed([], ticket({ comments: "New." }))).toBe("The comments of the ticket changed after the run.");
    expect(await changed([wiki], ticket(), "Prices hold the tax.")).toBe("The content of the context item Pricing changed after the run.");
    expect(await changed([wiki], ticket())).toBe("Factoree can no longer read the context item Pricing.");
  });

  it("refuses a run whose person answered a question", async () => {
    expect(await changed([item({ sourceId: "linear", ref: "linear:decision:d1", sha: null, path: null })], ticket())).toBe("A person answered a question of the run.");
  });

  it("refuses an older run whose ticket holds a section that its goal does not prove", async () => {
    const old = (section: string) => changed([], ticket({ description: `## Goal\n\n${DESCRIPTION}\n\n${section}` }), null, null);
    expect(await old("")).toBeNull();
    expect(await old("## Acceptance criteria\n\n- The total holds the tax.")).toBe("The ticket has acceptance criteria, and the run stored no hash of them.");
    expect(await old("## Open questions\n\n- Which tax?")).toBe("The ticket has open questions, and the run stored no hash of them.");
  });

  it("reads the two forms that Linear gives of one image as the same text", () => {
    const signed = "See ![shot](https://uploads.linear.app/a/b/c?signature=one)";
    expect(workItemSha256(TITLE, signed)).toBe(workItemSha256(TITLE, signed.replace("one", "two").replace("shot", "")));
    expect(workItemSha256(TITLE, signed)).not.toBe(workItemSha256(TITLE, signed.replace("a/b/c", "a/b/d")));
  });
});

describe("decisionsBeforeImplementation", () => {
  it("leaves out what the implementer of the past run said, and keeps what the refiner decided", () => {
    const early = { kind: "not_built" as const, statement: 'did not build "a chart"', reason: "no ticket sentence states it" };
    expect(decisionsBeforeImplementation([early, outsideSetDecision("acme/pay", "I moved the total into its client")])).toEqual([early]);
  });
});

describe("trialResult", () => {
  const end = (over: Partial<TrialEnd>): TrialEnd => ({ status: "FAILED", failureReason: null, failureMessage: "why", hungRole: null, ...over });

  it("counts a failed check against the model, and a fault of the infrastructure not", () => {
    expect(trialResult(end({ status: "READY_FOR_HUMAN", failureMessage: null })).status).toBe("passed");
    expect(trialResult(end({ failureReason: "VALIDATION_FAILED" })).status).toBe("failed");
    expect(trialResult(end({ failureReason: "INTERNAL_ERROR" })).status).toBe("not_run");
    expect(trialResult(end({ failureReason: "AGENT_HUNG", hungRole: "implementer" })).status).toBe("failed");
    expect(trialResult(end({ failureReason: "AGENT_HUNG", hungRole: "reviewer" })).status).toBe("not_run");
  });
});

describe("the start of a benchmark", () => {
  it("lets no trial start whose running neighbours already fill the cap", () => {
    expect(capPermits(10, 4, 3)).toBe("start");
    expect(capPermits(10, 4, 6)).toBe("wait");
    expect(capPermits(10, 10, 0)).toBe("reached");
  });

  it("proposes 10 past runs, half of them with repairs when there are enough", () => {
    const runs = Array.from({ length: 30 }, (_, index) => ({ runId: `r${String(index)}`, repairs: index < 20 ? 0 : 1 }));
    const proposed = proposePastRuns(runs);
    expect(proposed).toHaveLength(10);
    expect(proposed.filter((id) => runs.find((run) => run.runId === id)!.repairs > 0)).toHaveLength(5);
  });
});
