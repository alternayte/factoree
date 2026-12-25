import { describe, expect, it } from "vitest";
import type { ImplementActivityOutput } from "~/activities/agent.activities.js";
import { cleanSaysoLines, contestedSaysoLines, type EarlyFinding } from "~/domain/review/sayso.js";
import { earlyReviewFactsOf, type EarlyOutcome } from "~/workflows/agent-run/stages/early-review.js";
import { SaysoLedger } from "~/workflows/agent-run/stages/sayso-ledger.js";

const finding = (id: string, fields: Partial<EarlyFinding> = {}): EarlyFinding => ({
  id, rank: "blocker", severity: "blocker", category: "correctness", place: "src/a.ts:3", title: `Defect ${id}`, body: "b", preExisting: false, roundUrl: null, contestable: true, ...fields,
});
const answered = (...ids: string[]) =>
  ({ saysoAnswers: ids.map((id) => ({ finding: id, reason: "The guard holds.", citations: [{ path: "src/a.ts", line: 9 }] })) }) as unknown as ImplementActivityOutput;
const review = (findings: EarlyFinding[], ledger: Array<{ finding: string; status: string; decision?: { outcome: string; reason: string } }>, sent = true): EarlyOutcome => ({
  findings, missing: [], finished: [{ repository: "acme/app", roundUrl: "https://sayso.test/r/1", costUsd: 0.4, ledger }], answered: sent ? ["acme/app"] : [],
});

/** docs/specs/sayso-integration.md, "A contested finding". */
describe("SaysoLedger", () => {
  it("closes a withdrawn finding, keeps a kept one open and offers neither again", () => {
    const ledger = new SaysoLedger("acme/app", [finding("S-1"), finding("S-2"), finding("S-3", { rank: "listed" })]);
    expect(ledger.contestable()).toEqual([{ finding: "S-1" }, { finding: "S-2" }]);
    ledger.take(answered("S-1", "S-2", "S-3"));
    expect(ledger.answersFor("Acme/App").map(({ finding: id, key }) => [id, key])).toEqual([["S-1", "src/a.ts defect s-1"], ["S-2", "src/a.ts defect s-2"]]);

    const outcome = ledger.settle(
      review([finding("S-2")], [
        { finding: "S-1", status: "withdrawn", decision: { outcome: "withdrawn", reason: "The guard is there." } },
        { finding: "S-2", status: "open", decision: { outcome: "kept", reason: "The guard misses null." } },
      ]),
    );
    expect(outcome.findings).toMatchObject([{ id: "S-2", contested: true }]);
    ledger.startRepair();
    expect(ledger.contestable()).toEqual([]);
    expect(ledger.answersFor("acme/app")).toEqual([]);
    expect(ledger.closed()).toEqual({ fixed: [], withdrawn: ["acme/app#S-1"] });
    expect(ledger.contestedKeys("acme/app")).toHaveLength(2);
    expect(contestedSaysoLines(ledger.contested())).toEqual([
      'The implementer contested a Sayso finding (blocker, correctness) at src/a.ts:3: Defect S-1. Its answer: "The guard holds." (src/a.ts:9). Sayso withdrew the finding: "The guard is there.".',
      'The implementer contested a Sayso finding (blocker, correctness) at src/a.ts:3: Defect S-2. Its answer: "The guard holds." (src/a.ts:9). Sayso kept the finding: "The guard misses null.".',
    ]);
  });

  it("keeps a contested finding open while no review decided, because the code did not change", () => {
    const ledger = new SaysoLedger("acme/app", [finding("S-1")]);
    ledger.take(answered("S-1"));
    const outcome = ledger.settle({ findings: [], missing: [{ repository: "acme/app", reason: "Sayso is down" }], finished: [], answered: [] });
    expect(outcome.findings).toMatchObject([{ id: "S-1", rank: "blocker", contested: true }]);
    ledger.startRepair();
    expect(ledger.contestable()).toEqual([]);
    // The next early review still carries the answer, and its decision counts.
    expect(ledger.answersFor("acme/app")).toHaveLength(1);
    ledger.settle(review([], [{ finding: "S-1", status: "fixed" }]));
    expect(ledger.closed()).toEqual({ fixed: ["acme/app#S-1"], withdrawn: [] });
  });

  it("claims no fix after a later review that did not finish", () => {
    const ledger = new SaysoLedger("acme/app", []);
    ledger.settle(review([], [{ finding: "S-1", status: "fixed" }]));
    expect(ledger.closed().fixed).toEqual(["acme/app#S-1"]);
    ledger.settle({ findings: [], missing: [{ repository: "acme/app", reason: "Sayso is down" }], finished: [], answered: [] });
    expect(ledger.closed().fixed).toEqual([]);
  });

  it("states a clean review with its link and cost, and none beside an open major", () => {
    const ledger = new SaysoLedger("acme/app", []);
    const clean = ledger.settle(review([finding("S-3", { rank: "listed" })], []));
    expect(cleanSaysoLines(earlyReviewFactsOf(clean, true, ledger))).toEqual(["Sayso reviewed the patch and found nothing that blocks. It cost $0.40. https://sayso.test/r/1"]);
    const open = ledger.settle(review([finding("S-1", { rank: "major" })], []));
    expect(cleanSaysoLines(earlyReviewFactsOf(open, false, ledger))).toEqual([]);
  });
});
