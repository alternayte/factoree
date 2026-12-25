import type { ImplementActivityOutput } from "~/activities/agent.activities.js";
// The workflow bundler resolves a relative path only, so value imports do not use the `~/` alias.
import {
  contestedFindingKey,
  saysoFindingKey,
  type ContestableFinding,
  type EarlyFinding,
  type FinishedEarlyReview,
  type SaysoAnswer,
  type SaysoContest,
} from "../../../domain/review/sayso.js";
import type { EarlyOutcome } from "./early-review.js";

interface Contest {
  finding: EarlyFinding;
  repository: string;
  answer: SaysoAnswer;
  /** True once a request held the answer, so the finding is contested on its pull request. */
  sent: boolean;
  outcome: SaysoContest["outcome"];
  decision: string;
}

/**
 * docs/specs/sayso-integration.md. What the run knows about the Sayso findings of its patch: which ones
 * the implementer may answer, each answer with the decision of Sayso, and which findings Sayso closed.
 * It is plain state of the workflow, so it adds no command and no await.
 */
export class SaysoLedger {
  /** The findings that the implementer may answer in the attempt that runs now, and in the next one. */
  private offered = new Map<string, EarlyFinding>();
  private next: EarlyFinding[] = [];
  private readonly contests = new Map<string, Contest>();
  private readonly refused = new Map<string, string>();
  private readonly statuses = new Map<string, string>();
  /** The repositories whose last early review finished. Only its statuses describe the published patch. */
  private current = new Set<string>();
  private finished: FinishedEarlyReview[] = [];
  private last: EarlyOutcome | null = null;

  constructor(
    private readonly primary: string,
    first: readonly EarlyFinding[],
  ) {
    this.offer(first);
  }

  private keyOf(finding: { id?: string; repository?: string }): string | null {
    return finding.id === undefined ? null : saysoFindingKey(finding.id, finding.repository ?? this.primary);
  }

  private offer(findings: readonly EarlyFinding[]): void {
    this.offered = new Map(
      findings.flatMap((finding): Array<[string, EarlyFinding]> => {
        const key = this.keyOf(finding);
        return key === null || finding.contestable !== true || finding.rank === "listed" ? [] : [[key, finding]];
      }),
    );
  }

  /** A repair starts: only the findings of the review that joined it can be answered. */
  startRepair(): void {
    this.offer(this.next);
    this.next = [];
  }

  /** What the implementer may answer in this attempt. */
  contestable(): ContestableFinding[] {
    return [...this.offered.values()].flatMap((finding) =>
      finding.id === undefined ? [] : [{ finding: finding.id, ...(finding.repository === undefined ? {} : { repository: finding.repository }) }],
    );
  }

  /** Takes the answers of one implementer session that passed the gate, and why the others did not. */
  take(implementation: ImplementActivityOutput | null): void {
    for (const answer of implementation?.saysoAnswers ?? []) {
      const key = saysoFindingKey(answer.finding, answer.repository ?? this.primary);
      const finding = this.offered.get(key);
      if (finding === undefined) continue;
      this.offered.delete(key);
      this.refused.delete(key);
      this.contests.set(key, { finding, repository: finding.repository ?? this.primary, answer, sent: false, outcome: "undecided", decision: "" });
    }
    for (const { finding, repository, problem } of implementation?.refusedSaysoAnswers ?? []) {
      const key = saysoFindingKey(finding, repository ?? this.primary);
      if (this.offered.has(key)) this.refused.set(key, problem);
    }
  }

  /** The answers of one repository that Sayso did not decide on yet, for its next early review. */
  answersFor(repository: string): Array<SaysoAnswer & { key: string }> {
    return [...this.contests.values()]
      .filter((contest) => contest.outcome === "undecided" && contest.repository.toLowerCase() === repository.toLowerCase())
      .map((contest) => ({ ...contest.answer, key: contestedFindingKey(contest.finding) }));
  }

  /**
   * Reads the outcome of the early reviews of one attempt, and answers it as the run acts on it: a
   * contested finding that Sayso kept stays open and is not contested again. DI-21.675: with no decision
   * of Sayso, because its review is missing, the finding stays open too, because the code did not change.
   */
  settle(outcome: EarlyOutcome): EarlyOutcome {
    const finished = outcome.finished ?? [];
    this.current = new Set(finished.map((review) => review.repository.toLowerCase()));
    for (const repository of outcome.answered ?? []) {
      for (const contest of this.contests.values()) if (contest.outcome === "undecided" && contest.repository.toLowerCase() === repository.toLowerCase()) contest.sent = true;
    }
    for (const review of finished) {
      const ledger = new Map(review.ledger.map((entry) => [saysoFindingKey(entry.finding, review.repository), entry]));
      for (const [key, entry] of ledger) this.statuses.set(key, entry.status);
      for (const [key, contest] of this.contests) {
        if (contest.outcome !== "undecided" || contest.repository.toLowerCase() !== review.repository.toLowerCase()) continue;
        const entry = ledger.get(key);
        const open = entry?.status === "open";
        // The request held no answer, so an open finding says nothing about it.
        if (open && !contest.sent) continue;
        contest.outcome = open ? "kept" : entry?.status === "withdrawn" || entry?.decision?.outcome === "withdrawn" ? "withdrawn" : "closed";
        contest.decision = entry?.decision?.reason ?? "";
      }
    }
    const findings = outcome.findings.map((finding): EarlyFinding => {
      const key = this.keyOf(finding);
      if (key === null) return finding;
      if (this.contests.get(key)?.sent === true) {
        const contested: EarlyFinding = { ...finding, contested: true };
        delete contested.contestable;
        return contested;
      }
      const refusedAnswer = this.refused.get(key);
      return refusedAnswer === undefined ? finding : { ...finding, refusedAnswer };
    });
    const missing = new Set(outcome.missing.map((entry) => entry.repository.toLowerCase()));
    for (const contest of this.contests.values()) {
      if (contest.outcome !== "undecided" || !missing.has(contest.repository.toLowerCase())) continue;
      const open: EarlyFinding = { ...contest.finding, contested: true };
      delete open.contestable;
      findings.unshift(open);
    }
    this.next = findings;
    this.finished = finished.map(({ repository, roundUrl, costUsd }) => ({ repository, roundUrl, costUsd }));
    this.last = { ...outcome, findings };
    return this.last;
  }

  /** The finished reviews of the last attempt in which nothing blocks. */
  clean(): FinishedEarlyReview[] {
    const acting = new Set((this.last?.findings ?? []).filter((finding) => finding.rank !== "listed").map((finding) => (finding.repository ?? this.primary).toLowerCase()));
    return this.finished.filter((review) => !acting.has(review.repository.toLowerCase()));
  }

  /** Each contested finding of the run, for the proof pack. */
  contested(): SaysoContest[] {
    return [...this.contests.values()].map(({ finding, answer, outcome, decision }) => ({
      ...(finding.repository === undefined ? {} : { repository: finding.repository }),
      severity: finding.severity,
      category: finding.category,
      place: finding.place,
      title: finding.title,
      reason: answer.reason,
      citations: answer.citations,
      outcome,
      decision,
    }));
  }

  private keysOf(repository: string, wanted: (contest: Contest) => boolean): string[] {
    return [...this.contests.values()]
      .filter((contest) => wanted(contest) && contest.repository.toLowerCase() === repository.toLowerCase())
      .map((contest) => contestedFindingKey(contest.finding));
  }

  /** DI-21.676. The keys of the contested findings of one repository, for its new pull request. */
  contestedKeys(repository: string): string[] {
    return this.keysOf(repository, (contest) => contest.sent);
  }

  /** DI-21.682. The keys of the contested findings of one repository that Sayso withdrew. */
  withdrawnKeys(repository: string): string[] {
    return this.keysOf(repository, (contest) => contest.outcome === "withdrawn");
  }

  /**
   * DI-21.677. The findings, by their key, that the last finished review of their repository left as
   * `fixed` and as `withdrawn`. A finding of a repository whose last review did not finish is in neither.
   */
  closed(): { fixed: string[]; withdrawn: string[] } {
    const keys = (status: string): string[] =>
      [...this.statuses].filter(([key, value]) => value === status && this.current.has(key.slice(0, key.lastIndexOf("#")))).map(([key]) => key);
    const withdrawn = [...this.contests].filter(([, contest]) => contest.outcome === "withdrawn").map(([key]) => key);
    return { fixed: keys("fixed"), withdrawn: [...new Set([...keys("withdrawn"), ...withdrawn])] };
  }
}
