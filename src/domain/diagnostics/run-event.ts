import { z } from "zod";
import type { Logger } from "~/telemetry/logger.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { MAX_RETAINED_LOG_BYTES } from "~/domain/runs/retained-log.js";

/**
 * docs/specs/run-diagnostics.md. One fault or one Factoree decision of a run or a setup run, in
 * order. Factoree stores the raw redacted output and the facts it knows itself: the command, the
 * exit code, the allow list. It never parses the error format of one language or tool.
 */

/**
 * Whether the sandbox provider recorded egress: `recorded` on Kiln, `not_recorded` on a provider
 * with no egress log (E2B and Sprites, both docs read 2026-11-19), `unreadable` when the read failed.
 */
const egress = z.enum(["recorded", "not_recorded", "unreadable"]);

/** The hosts the egress log of the sandbox denied. Empty unless `egress` is `recorded`. */
const deniedHosts = z.array(z.string());

/** Host names in the output tail that the effective allow list does not hold. A guess, never evidence. */
const hostHints = z.array(z.string());

const commandDetail = z.object({
  /** bootstrap, warm, verify, seed, preview, services or setup_proof. */
  step: z.string(),
  command: z.string(),
  exitCode: z.number().nullable(),
  durationMs: z.number().nullable(),
  /** The redacted output tail of `buildRetainedLog`, or null when the command wrote nothing. */
  log: z.string().nullable(),
  egress,
  deniedHosts,
  hostHints,
});

/** docs/specs/sandbox-memory-and-size.md. The check, the kernel proof and the sampled peaks in MB. */
const sandboxFaultDetail = z.object({
  step: z.string(),
  command: z.string(),
  exitCode: z.number().nullable(),
  /** The processes the kernel killed, as "name (pid N)". Empty for a full disk. */
  killed: z.array(z.string()),
  kernelLines: z.array(z.string()),
  peakMemoryMb: z.number().nullable(),
  peakDiskMb: z.number().nullable(),
  totalMemoryMb: z.number().nullable(),
  totalDiskMb: z.number().nullable(),
  log: z.string().nullable(),
});

const sessionDetail = z.object({
  runner: z.string(),
  model: z.string().nullable(),
  exitCode: z.number().nullable(),
  /** What the runner reported last, redacted. An agent claim, shown as such. */
  summary: z.string(),
  log: z.string().nullable(),
  /** DI-21.689. What the sandbox shows about a session that exited 137. Absent for any other end. */
  kill: z
    .object({
      killed: z.array(z.string()),
      kernelLines: z.array(z.string()),
      kernelLog: z.enum(["read", "not_available"]),
      peakMemoryMb: z.number().nullable(),
      totalMemoryMb: z.number().nullable(),
    })
    .optional(),
  egress,
  deniedHosts,
  hostHints,
});

export const runEventDetailSchemas = {
  session_failed: sessionDetail,
  session_hung: z.object({
    runner: z.string(),
    silenceLimitMs: z.number(),
    // GitHub issue 84. The call the session waited on, and the end of its output. Absent in older events.
    openToolCall: z.object({ name: z.string(), input: z.string(), runningMs: z.number() }).optional(),
    log: z.string().nullable().optional(),
    processActivity: z.enum(["active", "idle", "unreadable"]).optional(),
  }),
  /** docs/specs/provider-unreachable.md. The session could not reach the model provider. */
  provider_unreachable: sessionDetail,
  command_failed: commandDetail,
  /** docs/specs/sandbox-memory-and-size.md. A Factoree check the kernel killed out of memory. */
  sandbox_out_of_memory: sandboxFaultDetail,
  /** docs/specs/sandbox-memory-and-size.md. A Factoree check that hit a full disk. */
  sandbox_disk_full: sandboxFaultDetail,
  plan_rejected: z.object({ problems: z.array(z.string()), round: z.enum(["first", "correction"]) }),
  proposal_rejected: z.object({ problem: z.string() }),
  selector_recheck: z.object({ assertionKeys: z.array(z.string()) }),
  check_unstable: z.object({ assertionKey: z.string(), reason: z.string() }),
  /**
   * docs/specs/proof-without-a-page.md. The base run of the last passed attempt: whether the base
   * sprite ran the plan, and why not when it did not.
   */
  base_run: z.object({ ran: z.boolean(), reason: z.string().nullable(), round: z.number() }),
  /** docs/specs/proof-without-a-page.md. The one more validator round of the Not proven checks. */
  not_proven_round: z.object({ assertionKeys: z.array(z.string()), result: z.string() }),
  retry_started: z.object({ what: z.string(), reason: z.string() }),
  /**
   * docs/specs/agent-reattach.md. An attempt of an agent activity took over the process an earlier
   * attempt started, after the worker stopped. `activityAttempt` is the Temporal attempt that did.
   */
  agent_reattached: z.object({ what: z.string(), processId: z.string(), activityAttempt: z.number() }),
  /** GitHub issue 142, DI-21.240. Factoree cut the reviewer's change description to the limit. */
  review_report_trimmed: z.object({ originalLength: z.number(), keptLength: z.number() }),
  repair_started: z.object({ repair: z.number(), reason: z.string() }),
  /**
   * docs/specs/cost-limits.md. The run spent its cost cap: before a session, or inside one when the
   * runner's own spend limit stopped it (`inSession`).
   */
  cost_cap_reached: z.object({ spentUsd: z.number(), capUsd: z.number(), inSession: z.boolean() }),
  /**
   * docs/specs/secret-in-patch.md. The patch adds a secret. `where` is the scan that found it: after
   * the capture of an attempt, at publication, or before the setup pull request. Each hit names the
   * file, the line (null for a binary file) and the secret name or credential format, never the value.
   */
  secret_in_patch: z.object({
    where: z.enum(["capture", "publication", "setup"]),
    hits: z.array(z.object({ file: z.string(), line: z.number().nullable(), secret: z.string() })),
  }),
  /**
   * Issue #157, DI-21.370. The triage of the findings that human decisions reference did not run or
   * gave no usable report, so the run went on with no verdict. `findings` is how many it held.
   */
  triage_skipped: z.object({ findings: z.number(), reason: z.string() }),
  /**
   * docs/specs/refiner-context-search.md. The refs of the refiner's `context` list that Factoree
   * dropped, each with why: the context gateway recorded no read of it in this run.
   */
  context_selection_dropped: z.object({ refs: z.array(z.object({ ref: z.string(), reason: z.string() })) }),
  /**
   * docs/specs/sandbox-url.md. The work sprite could not reach the context gateway at `url`, so the
   * refiner ran without it and the context suggestions froze as keyword hits.
   */
  context_gateway_unreachable: z.object({ url: z.string(), error: z.string() }),
  /**
   * docs/specs/pr-live-state.md, DI-21.406. The GitHub App installation refused the `Factoree` state
   * check of a pull request, because it has not accepted `checks: write`. The PR workflow goes on.
   */
  state_check_refused: z.object({ pullRequest: z.string(), headSha: z.string(), status: z.number(), reason: z.string() }),
  /**
   * docs/specs/sayso-early-review.md. An attempt got no early Sayso review of one target, and why. The
   * run goes on without it.
   */
  early_review_missing: z.object({ repository: z.string(), reason: z.string() }),
  /**
   * docs/specs/openspec.md. The repository holds a changed Factoree schema, so the run only reads its
   * OpenSpec specs and writes no change.
   */
  openspec_schema_changed: z.object({ repository: z.string() }),
  /** docs/specs/openspec.md. The implementer changed `openspec/`, so the attempt repairs. */
  openspec_edit: z.object({ repository: z.string() }),
  /** DI-21.724. The implementer removed files that a person added to the pull request, so the attempt repairs. */
  person_file_removed: z.object({ repository: z.string(), files: z.array(z.string()) }),
  /** docs/specs/openspec.md. Factoree's own render, archive or validation of the OpenSpec change failed. */
  openspec_failed: z.object({ repository: z.string(), step: z.enum(["render", "archive", "validate"]), error: z.string() }),
  run_ended: z.object({
    status: z.string(),
    reason: z.string().nullable(),
    /** The run status before the end, so the stage the run failed in. */
    lastStatus: z.string().nullable(),
    /** The newest fault event of the run, or null when Factoree recorded none. */
    causeEventId: z.string().nullable(),
  }),
} as const;

export type RunEventKind = keyof typeof runEventDetailSchemas;
export const RUN_EVENT_KINDS = Object.keys(runEventDetailSchemas) as RunEventKind[];
export type RunEventDetail<K extends RunEventKind> = z.infer<(typeof runEventDetailSchemas)[K]>;

/** The kinds that name a fault. The diagnosis takes its cause from the newest of them. */
export const FAULT_KINDS: readonly RunEventKind[] = [
  "session_failed",
  "session_hung",
  "provider_unreachable",
  "command_failed",
  "sandbox_out_of_memory",
  "sandbox_disk_full",
  "plan_rejected",
  "proposal_rejected",
  "cost_cap_reached",
  "secret_in_patch",
  "openspec_edit",
  "person_file_removed",
  "openspec_failed",
];

/** The run or the setup run an event belongs to. Exactly one. */
export type RunEventSubject = { runId: string; setupId?: never } | { setupId: string; runId?: never };

export type NewRunEvent = {
  [K in RunEventKind]: {
    tenantId: string;
    subject: RunEventSubject;
    /** A run status or a setup step, such as PREPARING or setup_proof. */
    stage: string;
    attempt: number;
    /** The agent role, or null for a Factoree step. */
    role: string | null;
    kind: K;
    message: string;
    detail: RunEventDetail<K>;
    /** The activity key, the kind and an ordinal, so a Temporal retry writes no second row. */
    idempotencyKey: string;
  };
}[RunEventKind];

export type RunEvent = NewRunEvent & { id: string; createdAt: Date };

export interface RunEventPageQuery {
  tenantId: string;
  subject: RunEventSubject;
  cursor?: string;
  limit: number;
}

export interface RunEventPage {
  items: RunEvent[];
  nextCursor: string | null;
}

/** The `run_event` table. */
export interface RunEventStore {
  /** Writes one event. A second write with the same idempotency key changes nothing. */
  record(event: NewRunEvent): Promise<void>;
  list(query: RunEventPageQuery): Promise<RunEventPage>;
  /** The newest event of the subject whose kind is in `kinds`, or null. */
  newest(tenantId: string, subject: RunEventSubject, kinds: readonly RunEventKind[]): Promise<RunEvent | null>;
  find(tenantId: string, id: string): Promise<RunEvent | null>;
}

/** The longest message an event keeps. */
export const MAX_EVENT_MESSAGE_CHARACTERS = 2_000;

const capText = (text: string, max: number): string => (text.length <= max ? text : `…${text.slice(-max)}`);

/** Redacts every string of a detail, and caps each at the retained log size. */
const redactDeep = (value: unknown, redactor: Redactor): unknown => {
  if (typeof value === "string") return capText(redactor.redactText(value), MAX_RETAINED_LOG_BYTES);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, redactor));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, redactor)]));
  }
  return value;
};

/** The dependencies of a writer of run events. Absent in a test that records none. */
export interface RunEventRecorder {
  store: RunEventStore;
  redactor: Redactor;
  logger: Logger;
}

/**
 * Writes one event. Redaction runs on every string first (SDD section 60). A failed write is
 * logged and dropped, because diagnostics must not end a run.
 */
export const recordRunEvent = async (recorder: RunEventRecorder | undefined, event: NewRunEvent): Promise<void> => {
  if (recorder === undefined) return;
  try {
    const detail = runEventDetailSchemas[event.kind].parse(redactDeep(event.detail, recorder.redactor));
    await recorder.store.record({
      ...event,
      message: capText(recorder.redactor.redactText(event.message), MAX_EVENT_MESSAGE_CHARACTERS),
      detail,
    } as NewRunEvent);
  } catch (error) {
    recorder.logger.error("the run event was not written", {
      tenant_id: event.tenantId,
      ...("runId" in event.subject && event.subject.runId !== undefined ? { run_id: event.subject.runId } : {}),
      ...("setupId" in event.subject && event.subject.setupId !== undefined ? { setup_id: event.subject.setupId } : {}),
      kind: event.kind,
      error: String(error),
    });
  }
};

/** The diagnosis of a failed run or setup: how it ended and the fault event that caused it. */
export interface Diagnosis {
  status: string;
  reason: string | null;
  stage: string | null;
  attempt: number | null;
  message: string;
  cause: RunEvent | null;
}
