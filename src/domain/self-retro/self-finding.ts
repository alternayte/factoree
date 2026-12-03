import { createHash } from "node:crypto";
import { z } from "zod";
import { failureClassOf, SELF_FINDING_KINDS, type SelfFindingKind } from "./failure-classes.js";
import { isProtectedPath } from "./protected-paths.js";

/**
 * docs/specs/self-retro.md. The self findings of a self retro. The typed fields (kind, failure
 * class, cited runs, cited lines, prediction, counts and fingerprint) hold no install data, so they
 * leave the install as they are. The free text (title, cause, change) passes the outward scrub.
 */

/** `creating` holds a finding while "Create issue" calls Linear (DI-21.448). */
export const SELF_FINDING_STATUSES = ["proposed", "already_proposed", "creating", "created", "reported", "dismissed"] as const;
export type SelfFindingStatus = (typeof SELF_FINDING_STATUSES)[number];

/** The numbers a prediction may move. A rate is in percentage points, a cost in US dollars. */
export const PREDICTION_METRICS = [
  "first_pass_rate",
  "repairs_per_run",
  "failure_class_rate",
  "hung_sessions_per_run",
  "cost_per_run",
  "human_touches_per_run",
] as const;
export type PredictionMetric = (typeof PREDICTION_METRICS)[number];

export const MAX_SELF_FINDINGS = 20;

/** A behaviour or a diet finding rests on this many runs from this many work items. One hard ticket is not a pattern. */
export const PATTERN_MIN_RUNS = 3;
export const PATTERN_MIN_WORK_ITEMS = 2;

const predictionSchema = z.object({
  metric: z.enum(PREDICTION_METRICS),
  direction: z.enum(["up", "down"]),
  amount: z.number(),
  regressions: z.string().max(2_000).default(""),
});
export type Prediction = z.infer<typeof predictionSchema>;

/** One finding as the agent writes it in findings.json. An agent claim until Factoree checks it. */
export const proposedSelfFindingSchema = z.object({
  kind: z.enum(SELF_FINDING_KINDS),
  failureClass: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  cause: z.string().min(1).max(8_000),
  change: z.string().min(1).max(8_000),
  runIds: z.array(z.string().min(1)).max(50).default([]),
  citedLines: z.array(z.object({ path: z.string().min(1).max(300), line: z.number().int() })).max(10).default([]),
  prediction: predictionSchema.nullable().optional(),
});

export const selfFindingsFileSchema = z.object({ findings: z.array(z.unknown()) });

export interface CitedLine {
  path: string;
  line: number;
  /** The text of the line at the running commit. */
  text: string;
}

export interface SelfFindingCounts {
  runs: number;
  workItems: number;
  repairs: number;
  humanTouches: number;
}

/** What one self retro read: the runs, with their work item, repairs and human touches. */
export interface SelfRetroInput {
  runs: ReadonlyMap<string, { workItem: string; repairs: number; humanTouches: number }>;
  /** The text of one line of the source archive at the running commit, or null when it does not exist. */
  lineAt: (path: string, line: number) => string | null;
}

export interface CheckedSelfFinding {
  kind: SelfFindingKind;
  failureClass: string;
  title: string;
  cause: string;
  change: string;
  runIds: string[];
  citedLines: CitedLine[];
  prediction: Prediction;
  counts: SelfFindingCounts;
  fingerprint: string;
  /** DI-21.436. A cited path is protected, so the issue of the finding is not delegated. */
  protectedCore: boolean;
}

export interface DroppedSelfFinding {
  title: string;
  reason: string;
}

/** The whitespace of a line collapsed, so an indent change keeps the fingerprint. */
export const normaliseLine = (text: string): string => text.trim().replace(/\s+/g, " ");

/**
 * docs/specs/self-retro.md. The first 12 hex characters of the SHA-256 of the kind, the failure
 * class, the cited path and the normalised cited line text. It holds no install data, so two
 * installs with the same fault produce the same fingerprint.
 */
export const fingerprintOf = (input: { kind: string; failureClass: string; path: string; lineText: string }): string =>
  createHash("sha256").update([input.kind, input.failureClass, input.path, normaliseLine(input.lineText)].join("\n")).digest("hex").slice(0, 12);

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

/**
 * docs/specs/self-retro.md. An agent claim is never evidence. Factoree drops a finding that cites a
 * run outside the input, a line that does not exist at the running commit, or no number to move. A
 * behaviour or diet finding needs 3 or more runs from 2 or more work items; a defect needs one run.
 */
export const checkSelfFinding = (raw: unknown, input: SelfRetroInput): { kept: CheckedSelfFinding } | { dropped: DroppedSelfFinding } => {
  const titleOf = (value: unknown): string =>
    value !== null && typeof value === "object" && typeof (value as { title?: unknown }).title === "string" ? (value as { title: string }).title.slice(0, 200) : "(no title)";
  const parsed = proposedSelfFindingSchema.safeParse(raw);
  if (!parsed.success) return { dropped: { title: titleOf(raw), reason: `it does not match the finding schema: ${parsed.error.issues[0]?.message ?? "invalid"}` } };
  const finding = parsed.data;
  const drop = (reason: string) => ({ dropped: { title: finding.title, reason } });
  const failureClass = failureClassOf(finding.failureClass);
  if (failureClass === null) return drop(`the failure class ${finding.failureClass} is not on the fixed list`);
  if (!failureClass.kinds.includes(finding.kind)) return drop(`a ${finding.kind} finding cannot name the failure class ${failureClass.slug}`);
  const runIds = unique(finding.runIds);
  const foreign = runIds.find((id) => !input.runs.has(id));
  if (foreign !== undefined) return drop(`it cites the run ${foreign}, which is not in the self retro input`);
  if (runIds.length === 0) return drop("it cites no run");
  const workItems = new Set(runIds.map((id) => input.runs.get(id)!.workItem));
  if (finding.kind !== "defect" && (runIds.length < PATTERN_MIN_RUNS || workItems.size < PATTERN_MIN_WORK_ITEMS)) {
    return drop(`a ${finding.kind} finding needs ${PATTERN_MIN_RUNS} or more runs from ${PATTERN_MIN_WORK_ITEMS} or more work items, and it cites ${runIds.length} runs from ${workItems.size}`);
  }
  if (finding.citedLines.length === 0) return drop("it cites no line of the running commit");
  const citedLines: CitedLine[] = [];
  for (const cited of finding.citedLines) {
    const path = cited.path.trim().replace(/^\.\/+/, "");
    const text = input.lineAt(path, cited.line);
    if (text === null) return drop(`it cites ${path}:${cited.line}, which does not exist at the running commit`);
    if (!citedLines.some((entry) => entry.path === path && entry.line === cited.line)) citedLines.push({ path, line: cited.line, text });
  }
  const prediction = finding.prediction;
  if (prediction === null || prediction === undefined || !Number.isFinite(prediction.amount) || prediction.amount <= 0) return drop("it predicts no number to move");
  if (prediction.metric === "failure_class_rate" && failureClass.kinds.length === 1 && failureClass.kinds[0] === "diet") {
    return drop("a diet class matches no run, so its failure class rate cannot move");
  }
  const first = citedLines[0]!;
  const runs = runIds.map((id) => input.runs.get(id)!);
  return {
    kept: {
      kind: finding.kind,
      failureClass: failureClass.slug,
      title: finding.title.trim(),
      cause: finding.cause.trim(),
      change: finding.change.trim(),
      runIds,
      citedLines,
      prediction: { ...prediction, regressions: prediction.regressions.trim() },
      counts: {
        runs: runIds.length,
        workItems: workItems.size,
        repairs: runs.reduce((sum, run) => sum + run.repairs, 0),
        humanTouches: runs.reduce((sum, run) => sum + run.humanTouches, 0),
      },
      fingerprint: fingerprintOf({ kind: finding.kind, failureClass: failureClass.slug, path: first.path, lineText: first.text }),
      protectedCore: citedLines.some((line) => isProtectedPath(line.path)),
    },
  };
};

/** The words of a prediction, for the issue, the pull request body and the report. */
export const predictionSentence = (prediction: Prediction): string => {
  const unit = prediction.metric.endsWith("_rate") ? " percentage points" : prediction.metric === "cost_per_run" ? " USD" : "";
  const regressions = prediction.regressions === "" ? "" : ` It may cause: ${prediction.regressions}`;
  return `${prediction.metric} ${prediction.direction === "up" ? "rises" : "falls"} by ${prediction.amount}${unit}.${regressions}`;
};
