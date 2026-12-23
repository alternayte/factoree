import type { CheckOnCommit } from "~/domain/pull-requests/review-apps.js";
import { saysoAppOf, saysoHeadOf, saysoStillReviews, type SaysoHead } from "~/domain/pull-requests/sayso-head.js";
import { reviewAppVerdict } from "~/domain/pull-requests/review-apps.js";
import { saysoMuted, SaysoError, type InstallSayso } from "~/domain/review/sayso.js";
import type { Logger } from "~/telemetry/logger.js";

export interface SaysoHeadDependencies {
  /** docs/specs/sayso-early-review.md. The Sayso of the install, or null with no connection. */
  sayso?: (() => Promise<InstallSayso | null>) | undefined;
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
 * caller decides what an unread head means. DI-21.540: a stored app that the product mutes ends the
 * read before any call, so an outage of a muted Sayso holds nothing. A repository that Sayso does not
 * know is `absent`, so the check of Sayso counts as before the spec.
 */
export const readSaysoHead = async (dependencies: SaysoHeadDependencies, input: SaysoHeadInput): Promise<SaysoHead> => {
  if (dependencies.sayso === undefined) return { kind: "absent" };
  const redact = dependencies.redactText ?? ((text: string) => text);
  const log = { pull_request: `${input.repository}#${String(input.number)}`, head: input.headSha };
  try {
    const sayso = await dependencies.sayso();
    if (sayso === null || saysoMuted(sayso.appSlug, input.denyList)) return { kind: "absent" };
    const review = await sayso.client.headReview(input.repository, input.number, input.headSha);
    const seen = saysoAppOf(input.checks, review.roundId);
    if (seen !== null && seen !== sayso.appSlug) {
      await sayso.recordApp(seen).catch((error: unknown) => {
        dependencies.logger.warn("the Sayso app was not stored, so the next read stores it", { ...log, error: String(error) });
      });
    }
    return saysoHeadOf({ ...review, reason: redact(review.reason) }, input.checks, input.denyList, sayso.appSlug);
  } catch (error) {
    if (error instanceof SaysoError && error.fault === "unknown_repository") return { kind: "absent" };
    const reason = redact(error instanceof SaysoError ? error.message : "the Sayso connection could not be read");
    dependencies.logger.warn("the Sayso review of a head was not read", { ...log, error: reason });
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
    if (!saysoStillReviews(head) || head.kind !== "read" || head.appSlug === null || !["acts", "success"].includes(reviewAppVerdict(input.checks, head.appSlug))) return head;
    await wait(ROUND_END_WAIT_MS);
    head = await readSaysoHead(dependencies, input);
  }
  return head;
};
