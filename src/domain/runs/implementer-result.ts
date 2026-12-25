import { z } from "zod";
import { MAX_SAYSO_ANSWERS, type SaysoAnswer } from "~/domain/review/sayso.js";
import type { MissingHost } from "./egress.js";

// The schema is not strict. A field the implementer adds must not hide a host it named, because a
// named host can only stop a Run.
const resultSchema = z.object({
  missingHosts: z.array(z.object({ host: z.string().min(1), reason: z.string().default("") })).max(20).default([]),
  // docs/specs/change-sets.md, DI-21.142. The repositories outside the set the change needs.
  missingRepositories: z.array(z.object({ repository: z.string().min(1), reason: z.string().default("") })).max(20).default([]),
});

/** docs/specs/change-sets.md, DI-21.142. One repository outside the set that the implementer needs. */
export interface MissingRepository {
  repository: string;
  reason: string;
}

/** docs/specs/sayso-integration.md. One answer as the implementer wrote it. The gate decides on the missing parts. */
const answerSchema = z.object({
  finding: z.string().trim().min(1).max(100),
  repository: z.string().trim().min(1).max(300).nullish(),
  reason: z.string().default(""),
  citations: z.array(z.object({ path: z.string(), line: z.number() })).default([]),
});

/**
 * docs/specs/sayso-integration.md, DI-21.675. The answers to Sayso findings in the implementer result
 * file. Each entry is read alone, so a malformed one hides neither another answer nor a host. An entry
 * that names a finding and has another fault reads as an answer with no reason and no citation, which
 * the gate refuses with a reason.
 */
export const parseSaysoAnswers = (text: string): SaysoAnswer[] => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const entries = typeof json === "object" && json !== null ? (json as { saysoAnswers?: unknown }).saysoAnswers : undefined;
  if (!Array.isArray(entries)) return [];
  return entries.slice(0, MAX_SAYSO_ANSWERS).flatMap((entry: unknown): SaysoAnswer[] => {
    const parsed = answerSchema.safeParse(entry);
    if (parsed.success) {
      const { finding, repository, reason, citations } = parsed.data;
      return [{ finding, ...(repository === undefined || repository === null ? {} : { repository }), reason, citations }];
    }
    const named = answerSchema.pick({ finding: true }).safeParse(entry);
    return named.success ? [{ finding: named.data.finding, reason: "", citations: [] }] : [];
  });
};

/**
 * docs/specs/egress-honesty-and-issue-status.md, DI-21.47. The hosts of the implementer result
 * file, or null when the text is not a valid result.
 */
export const parseImplementerResult = (text: string): MissingHost[] | null => parseResult(text)?.missingHosts ?? null;

/** DI-21.142. The repositories of the implementer result file, or null when the text is not a valid result. */
export const parseImplementerRepositories = (text: string): MissingRepository[] | null => parseResult(text)?.missingRepositories ?? null;

const parseResult = (text: string): z.infer<typeof resultSchema> | null => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = resultSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
};
