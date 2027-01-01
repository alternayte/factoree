/**
 * docs/specs/pr-proof.md. A PR proof: its settings, its ids and its records. A workflow imports this
 * file by a relative path, so it imports no Node module and no SDK.
 */

export const PR_PROOF_MODES = ["off", "asked", "automatic"] as const;
/** The repository setting "Prove other pull requests". */
export type PrProofMode = (typeof PR_PROOF_MODES)[number];
export const prProofModeOf = (value: string): PrProofMode => PR_PROOF_MODES.find((mode) => mode === value) ?? "off";

/** An automatic proof starts when the pull request had no new push for this long. */
export const PR_PROOF_QUIET_MS = 2 * 60_000;
/** A proof starts once, and again at most twice after a run took its sandbox. */
export const PR_PROOF_STARTS = 3;

const RUN_ID = "pr-proof:";
/** The run id of one start of a PR proof. Its prefix marks the run in every place that knows only the id. */
export const prProofRunId = (uuid: string): string => `${RUN_ID}${uuid}`;
export const isPrProofRunId = (runId: string): boolean => runId.startsWith(RUN_ID);

/** One workflow serves one pull request, so a new push finds the open proof. */
export const prProofWorkflowId = (repositoryId: string, number: number): string => `pr-proof-${repositoryId}-${String(number)}`;
export const prProofRunWorkflowId = (runId: string): string => `pr-proof-run-${runId.slice(RUN_ID.length)}`;

export type PrProofTrigger = "automatic" | "asked";
export type PrProofStatus = "waiting" | "running" | "finished" | "cancelled";
export type PrProofConclusion = "success" | "neutral" | "failure";

/** What one event of a pull request tells its workflow. */
export type PrProofEvent =
  /** A head that Automatic may prove after the quiet time. `pushed` is true when the head is new. */
  | { kind: "automatic"; pushed: boolean }
  /** A comment that asks for a proof. The workflow reads the write access of its author first. */
  | { kind: "asked"; login: string }
  /** A new head in the mode When asked. It only stops the open proof. */
  | { kind: "pushed" }
  | { kind: "closed" };

/** The issue that the criteria come from. */
export interface ProofIssue {
  tracker: "workspace" | "github";
  /** `FAC-12` or `owner/repo#12`. */
  reference: string;
  url: string;
  title: string;
  /** The display name of the author, or null when the tracker names none. */
  author: string | null;
  /** The last change of its title or description, ISO 8601. */
  editedAt: string;
  /** The SHA-256 of the title and the description, as a reader sees them. */
  sha256: string;
  /** True when the pull request says that it does the whole issue. */
  whole: boolean;
}

/** The criteria of the issue that no check proves. They freeze with the contract. */
export interface FrozenRemarks {
  unclear: Array<{ question: string; quote: string }>;
  /** The criteria that a person judges by eye, with the route of their page. */
  forYourEye: Array<{ id: string; statement: string; route: string }>;
  unchecked: string[];
  /** What Factoree could not read of the issue. */
  notes: string[];
}

export const TAKEN_REASON = `A run took the sandbox of this proof ${String(PR_PROOF_STARTS)} times.`;
export const BUDGET_REASON = "The product spent its monthly budget.";

/**
 * True when a comment asks for a proof: a line that holds `@<slug> check`, outside a quote and a code
 * block. `mentionsApp` already found the mention, so this reads only the word after it.
 */
export const asksForProof = (body: string, appSlug: string | null): boolean => {
  if (appSlug === null || appSlug === "") return false;
  const slug = appSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const command = new RegExp(`(^|[^a-z0-9_/@.-])@${slug}(\\[bot\\])?[\\s:,]+check\\b`, "i");
  let fenced = false;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fenced = !fenced;
      continue;
    }
    if (!fenced && !trimmed.startsWith(">") && command.test(line.replace(/`[^`]*`/g, ""))) return true;
  }
  return false;
};
