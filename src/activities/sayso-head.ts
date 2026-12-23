import type { CheckOnCommit } from "~/domain/pull-requests/review-apps.js";
import { saysoHeadOf, saysoStillReviews, type SaysoHead } from "~/domain/pull-requests/sayso-head.js";
import { reviewAppVerdict } from "~/domain/pull-requests/review-apps.js";
import { SaysoError, type SaysoClient } from "~/domain/review/sayso.js";
import type { Logger } from "~/telemetry/logger.js";

export interface SaysoHeadDependencies {
  /** docs/specs/sayso-early-review.md. The Sayso of the install, or null with no connection. */
  sayso?: (() => Promise<SaysoClient | null>) | undefined;
  redactText?: ((text: string) => string) | undefined;
  logger: Logger;
}

export interface SaysoHeadInput {
  repository: string;
  number: number;
  headSha: string;
  checks: readonly CheckOnCommit[];
  denyList: readonly string[];
}

/** Sayso completes its check before it ends the round, so the two differ for a moment. */
const ROUND_END_READS = 5;
const ROUND_END_WAIT_MS = 3_000;

/**
 * docs/specs/sayso-early-review.md. Reads what Sayso says about one head. A fault never throws: the
 * caller decides what an unread head means. A Sayso with no service API and a repository Sayso does not
 * know are `absent`, so the check of Sayso counts as before the spec.
 */
export const readSaysoHead = async (dependencies: SaysoHeadDependencies, input: SaysoHeadInput): Promise<SaysoHead> => {
  if (dependencies.sayso === undefined) return { kind: "absent" };
  const redact = dependencies.redactText ?? ((text: string) => text);
  try {
    const client = await dependencies.sayso();
    if (client === null) return { kind: "absent" };
    const review = await client.headReview(input.repository, input.number, input.headSha);
    return saysoHeadOf({ ...review, reason: redact(review.reason) }, input.checks, input.denyList);
  } catch (error) {
    if (error instanceof SaysoError && (error.fault === "unsupported" || error.fault === "unknown_repository")) return { kind: "absent" };
    const reason = redact(error instanceof SaysoError ? error.message : "the Sayso connection could not be read");
    dependencies.logger.warn("the Sayso review of a head was not read", { pull_request: `${input.repository}#${String(input.number)}`, head: input.headSha, error: reason });
    return { kind: "unread", reason };
  }
};

/** `readSaysoHead` for the settle: with its check complete, it waits a moment for the end of the round. */
export const readSettledSaysoHead = async (
  dependencies: SaysoHeadDependencies,
  input: SaysoHeadInput,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<SaysoHead> => {
  let head = await readSaysoHead(dependencies, input);
  for (let read = 1; read < ROUND_END_READS; read += 1) {
    if (!saysoStillReviews(head) || head.kind !== "read" || head.appSlug === null || reviewAppVerdict(input.checks, head.appSlug) === "pending") return head;
    await wait(ROUND_END_WAIT_MS);
    head = await readSaysoHead(dependencies, input);
  }
  return head;
};
