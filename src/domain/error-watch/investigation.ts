import { z } from "zod";
import { withFrozenChecks } from "~/domain/validation/frozen-check.js";
import { buildValidationContract, type ValidationCriterion } from "~/domain/validation/validation-contract-builder.js";
import type { OnBase, ValidationContract, ValidationMethod } from "~/domain/validation/validation-contract.js";
import { safeErrorClass, shortErrorClass, type ErrorInvestigationRecord, type ProductionErrorRecord } from "./error-watch.js";

export const MAX_CITATIONS = 10;
const MAX_CAUSE = 4_000;
const MAX_TEST_FILE = 40_000;

/** A new file inside the repository. No segment starts with a dot, so it is no config, workflow or git file. */
const NEW_FILE = /^(?:(?!\.)[\w@+.()[\]-]+\/)+(?!\.)[\w@+.()[\]-]+$/;

const citationSchema = z.object({ file: z.string().trim().min(1).max(500), line: z.number().int().positive() }).strict();

const reproductionSchema = z
  .object({
    /** One validation plan entry. The plan parser checks it, with an assertion id from Factoree. */
    entry: z.looseObject({ kind: z.enum(["http", "browser", "command", "probe"]) }),
    testFile: z
      .object({ path: z.string().max(300).regex(NEW_FILE, "name a new file in a folder of the repository"), content: z.string().min(1).max(MAX_TEST_FILE) })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();
export type Reproduction = z.infer<typeof reproductionSchema>;

export const investigationResultSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("cause"),
      cause: z.string().trim().min(1).max(MAX_CAUSE),
      citations: z.array(citationSchema).min(1).max(MAX_CITATIONS),
      reproduction: reproductionSchema.nullable().default(null),
    })
    .strict(),
  z.object({ outcome: z.literal("inconclusive"), reason: z.string().trim().min(1).max(MAX_CAUSE) }).strict(),
]);
export type InvestigationResult = z.infer<typeof investigationResultSchema>;

export const parseInvestigationResult = (text: string): { result: InvestigationResult } | { problem: string } => {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return { problem: "The investigator wrote a result that is not JSON." };
  }
  const parsed = investigationResultSchema.safeParse(document);
  if (parsed.success) return { result: parsed.data };
  const issue = parsed.error.issues[0]!;
  return { problem: `The result of the investigator does not match its schema: ${issue.path.join(".") || "the document"}: ${issue.message}` };
};

/** What the runs of a reproduction showed. */
export interface ReproductionRecord extends Reproduction {
  /** Each run: the commit, whether the check failed, whether its output held the error class, and why it ended so. */
  runs: ReproductionRun[];
}

export interface ReproductionRun {
  sha: string;
  result: "failed" | "passed" | "blocked";
  holdsClass: boolean;
  reason: string;
}

const METHODS: Record<Reproduction["entry"]["kind"], ValidationMethod> = { http: "http", browser: "browser", command: "command", probe: "command" };

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The check that the entry runs, as the contract names it. */
const targetOf = (reproduction: Reproduction): string => {
  const { entry, testFile } = reproduction;
  if (testFile !== null) return testFile.path;
  const fields = entry as Record<string, unknown>;
  switch (entry.kind) {
    case "http": {
      const requests = Array.isArray(fields["requests"]) ? (fields["requests"] as Array<Record<string, unknown>>) : [];
      const request = (fields["request"] as Record<string, unknown> | undefined) ?? requests.at(-1) ?? {};
      return `${text(request["method"])} ${text(request["path"])}`.trim();
    }
    case "browser": {
      const steps = Array.isArray(fields["steps"]) ? (fields["steps"] as Array<Record<string, unknown>>) : [];
      return text(steps.find((step) => step["action"] === "goto")?.["path"]) || "/";
    }
    case "command": {
      const command = (fields["command"] ?? {}) as Record<string, unknown>;
      return text(command["run"]);
    }
    case "probe":
      return `the probe ${text(fields["probe"])} with the input ${text(fields["input"])}`;
  }
};

/** The one line of the issue that the frozen reproduction proves. Refinement replaces it with the criterion. */
export const REPRODUCTION_STATEMENT = "The check that reproduced this production error passes with the change.";

/** docs/specs/error-watch.md. The reproduction as an acceptance criterion with a base prediction. */
export const reproductionCriterion = (reproduction: Reproduction, errorClass: string, onBase: OnBase, repository: string): ValidationCriterion => ({
  id: "AC-E1",
  statement: `The reproduction of the production error ${safeErrorClass(errorClass)} passes with the change.`,
  source: "production error: reproduced by Factoree",
  method: reproduction.testFile === null ? METHODS[reproduction.entry.kind] : "test",
  target: targetOf(reproduction),
  onBase,
  check: { repository, entry: reproduction.entry, testFile: reproduction.testFile },
});

/**
 * DI-21.602. The criteria of a run for a reproduced error: the reproduction itself in place of each
 * criterion that the refiner made from its line in the issue. After a deploy the base holds the
 * reproduction and passes it, so a follow-up run cannot prove the error with it on the base.
 */
export const withReproductionCriterion = (
  accepted: readonly ValidationCriterion[],
  quotes: ReadonlyArray<string | null>,
  { investigation, error }: { investigation: ErrorInvestigationRecord; error: ProductionErrorRecord },
): ValidationCriterion[] => {
  if (!investigation.reproduced || investigation.reproduction === null) return [...accepted];
  const plain = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").replace(/^[-* ]+|[. ]+$/g, "");
  const line = plain(REPRODUCTION_STATEMENT);
  const fromLine = new Set(quotes.flatMap((quote, index) => (quote !== null && plain(quote) !== "" && (line.includes(plain(quote)) || plain(quote).includes(line)) ? [`AC-R${String(index + 1)}`] : [])));
  return [
    ...accepted.filter((criterion) => !fromLine.has(criterion.id) && plain(criterion.statement) !== line),
    reproductionCriterion(investigation.reproduction as Reproduction, error.errorClass, investigation.measurements.length === 0 ? "fails" : "passes", investigation.repositoryFullName),
  ];
};

/** The contract and the plan of one run of a reproduction. */
export const reproductionPlan = (reproduction: Reproduction, errorClass: string, runId: string, repository: string): { contract: ValidationContract; planText: string } => {
  const criterion = reproductionCriterion(reproduction, errorClass, "fails", repository);
  const { contract } = buildValidationContract({ runId, workItem: "production error", goal: "Reproduce a production error.", acceptanceCriteria: [criterion], humanAssertions: [] });
  return { contract, planText: withFrozenChecks(JSON.stringify({ version: 1, entries: [] }), contract) };
};

const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when an output holds the full or the short name of the error class as a whole word. */
export const holdsErrorClass = (output: string, errorClass: string): boolean =>
  [errorClass, shortErrorClass(errorClass)].some((name) => name.trim() !== "" && new RegExp(`(?<![A-Za-z0-9_])${escaped(name.trim())}(?![A-Za-z0-9_])`).test(output));

export const isReproducedBy = (runs: readonly ReproductionRun[]): boolean => runs.length === 2 && runs.every((run) => run.result === "failed" && run.holdsClass);
