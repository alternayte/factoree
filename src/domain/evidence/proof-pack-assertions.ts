import type { EvidenceRecord } from "~/domain/evidence/evidence.js";
import type { ProofPackAssertion, ProofPackEvidenceRef } from "~/domain/evidence/proof-pack.js";
import { NOT_CHECKED_REASON } from "~/domain/runs/run-draft.js";
import type { BaseOutcomeRecord } from "~/domain/validation/base-run.js";
import type { ValidationContractStore } from "~/domain/validation/validation-contract-store.js";
import type { ValidationResultStore } from "~/domain/validation/validation-result-store.js";

/** The source prefix of an artefact that a check wrote in the base sprite. */
export const BASE_SOURCE = "base:";

type StoredAssertion = NonNullable<Awaited<ReturnType<ValidationContractStore["findByRun"]>>>["assertions"][number];
type ResultRow = Awaited<ReturnType<ValidationResultStore["listForRun"]>>[number];

/** Reads one number out of evidence metadata. An absent value becomes -1, never a silent 0. */
export const metadataNumber = (metadata: Record<string, unknown>, key: string): number =>
  typeof metadata[key] === "number" ? metadata[key] : -1;

/**
 * docs/specs/proof-without-a-page.md. What one side of a check observed, from the metadata of its
 * artefacts: the status of an http check, the matched line of a probe or a command with an expected
 * output, or the exit code of a command. Null when the metadata names none of them.
 */
export const observedOf = (metadata: ReadonlyArray<Record<string, unknown>>): string | null => {
  for (const item of metadata) {
    if (typeof item["status"] === "number" && typeof item["method"] === "string") return String(item["status"]);
  }
  for (const item of metadata) {
    if (typeof item["matchedLine"] === "string") return `"${item["matchedLine"]}"`;
    // A check that expected an output and found no line holding it says so, never only its exit code.
    if (typeof item["probe"] === "string" || typeof item["expectOutputContains"] === "string") return "no matching line";
  }
  for (const item of metadata) {
    if (typeof item["exitCode"] === "number" && typeof item["command"] === "string") return `exit ${String(item["exitCode"])}`;
  }
  return null;
};

/** The artefact metadata of a stored base outcome. */
const baseArtifactMetadata = (evidence: Record<string, unknown>): Array<Record<string, unknown>> => {
  const artifacts = evidence["artifacts"];
  if (!Array.isArray(artifacts)) return [];
  return artifacts.flatMap((artifact): Array<Record<string, unknown>> => {
    if (typeof artifact !== "object" || artifact === null) return [];
    const metadata = (artifact as { metadata?: Record<string, unknown> | null }).metadata;
    return typeof metadata === "object" && metadata !== null ? [metadata] : [];
  });
};

/**
 * SDD section 42. Each assertion of a frozen contract with what Factoree stored of its check: its last
 * result, its evidence and its result on the old code. `attempt` names one attempt, or null for the
 * last one. The proof pack and the comment of a PR proof read it.
 */
export const proofPackAssertions = (input: {
  assertions: readonly StoredAssertion[];
  results: readonly ResultRow[];
  evidence: readonly EvidenceRecord[];
  bases: ReadonlyMap<string, BaseOutcomeRecord>;
  attempt: number | null;
}): ProofPackAssertion[] => {
  const evidenceRows = input.evidence.filter((row) => !row.source.startsWith(BASE_SOURCE));
  // SDD section 42. The last attempt of one assertion is its outcome. An earlier repair
  // attempt is history, and it must not decide what the Proof Pack reports.
  const latest = new Map<string, ResultRow>();
  for (const row of input.results) {
    if (input.attempt !== null && row.attempt !== input.attempt) continue;
    const held = latest.get(row.assertionKey);
    if (held === undefined || row.attempt >= held.attempt) latest.set(row.assertionKey, row);
  }

  // SDD section 42. A repair leaves the artefacts of the failed attempt beside those of the
  // passing one. Only the last attempt describes the change Factoree published, so a failure
  // screenshot must never sit next to a PASS. A row that carries no attempt yields -1, and
  // every row of that assertion then matches, so nothing is ever silently dropped.
  const lastAttemptByAssertion = new Map<string, number>();
  for (const row of evidenceRows) {
    if (row.validationAssertionId === null) continue;
    const attempt = metadataNumber(row.metadata, "attempt");
    if (input.attempt !== null && attempt !== input.attempt) continue;
    const held = lastAttemptByAssertion.get(row.validationAssertionId);
    if (held === undefined || attempt > held) {
      lastAttemptByAssertion.set(row.validationAssertionId, attempt);
    }
  }

  const evidenceByAssertion = new Map<string, ProofPackEvidenceRef[]>();
  // docs/specs/browser-network-control.md. The assertion log of the last attempt records whether
  // the plan injected a failed request.
  const injectedFailure = new Set<string>();
  for (const row of evidenceRows) {
    if (row.validationAssertionId === null) continue;
    if (metadataNumber(row.metadata, "attempt") !== lastAttemptByAssertion.get(row.validationAssertionId)) {
      continue;
    }
    if (row.kind === "assertion-log" && row.metadata["injectedFailure"] === true) {
      injectedFailure.add(row.validationAssertionId);
    }
    const list = evidenceByAssertion.get(row.validationAssertionId) ?? [];
    list.push({
      kind: row.kind,
      source: row.source,
      sha256: row.sha256,
      storageRef: row.storageRef,
    });
    evidenceByAssertion.set(row.validationAssertionId, list);
  }

  return input.assertions.map((assertion) => {
    const outcome = latest.get(assertion.id);
    const base = input.bases.get(assertion.id);
    // A check the Not proven round rewrote shows what the rewritten entry observed on the change.
    const changeRows = evidenceRows.filter(
      (row) => row.validationAssertionId === assertion.rowId && metadataNumber(row.metadata, "attempt") === lastAttemptByAssertion.get(assertion.rowId),
    );
    const rewritten = changeRows.filter((row) => row.source.startsWith("not-proven:"));
    const changeObserved = observedOf((base !== undefined && base.round > 1 && rewritten.length > 0 ? rewritten : changeRows.filter((row) => !row.source.startsWith("not-proven:"))).map((row) => row.metadata));
    const baseObserved = base === undefined ? null : observedOf(baseArtifactMetadata(base.evidence));
    const change = base === undefined ? undefined : (base.evidence["change"] as { result?: string; reason?: string } | undefined);
    return {
      id: assertion.id,
      requirement: assertion.requirement,
      statement: assertion.statement,
      method: assertion.method,
      requiredEvidence: assertion.evidence,
      // An assertion with no result row proved nothing. BLOCKED is the honest report, and
      // SDD section 68 then refuses the completion.
      result: outcome?.result ?? "BLOCKED",
      reason: outcome?.reason ?? (input.attempt === null ? "No result row exists for this assertion." : NOT_CHECKED_REASON),
      evidence: evidenceByAssertion.get(assertion.rowId) ?? [],
      injectedFailure: injectedFailure.has(assertion.rowId),
      ...(assertion.onBase === undefined ? {} : { onBase: assertion.onBase }),
      ...(base === undefined
        ? {}
        : {
            base: {
              outcome: base.outcome,
              reason: base.reason,
              buildNotChecked: base.buildNotChecked,
              evidence: base.evidence,
              pictures: input.evidence
                .filter(
                  (row) =>
                    row.validationAssertionId === assertion.rowId &&
                    row.source.startsWith(BASE_SOURCE) &&
                    metadataNumber(row.metadata, "attempt") === base.attempt &&
                    metadataNumber(row.metadata, "round") === base.round,
                )
                .map((row) => ({ kind: row.kind, source: row.source, sha256: row.sha256, storageRef: row.storageRef })),
            },
            observed: { base: baseObserved, change: changeObserved },
          }),
      // The rewritten entry of the Not proven round replaces the reason of the change side.
      ...(change?.reason === undefined ? {} : { reason: `After the Not proven round: ${change.reason}` }),
    };
  });
};
