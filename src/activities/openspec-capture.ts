import { ApplicationFailure } from "@temporalio/activity";
import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import type { Redactor } from "~/telemetry/redaction.js";
import { capturePatch, type PatchDependencies, type VerifiedPatch } from "~/domain/publishing/patch.js";
import { recordRunEvent, type RunEventRecorder } from "~/domain/diagnostics/run-event.js";
import { OPENSPEC_DEFECT_TYPE, OPENSPEC_EDIT_TYPE } from "~/domain/openspec/openspec-failure-types.js";
import { OpenSpecWorkspaceError, renderInWorkSprite, validateInCheckSprite } from "~/domain/openspec/openspec-workspace.js";
import type { OpenSpecChange } from "~/domain/openspec/spec-change.js";

export interface OpenSpecCaptureContext {
  sandbox: Sandbox;
  redactor: Redactor;
  events: RunEventRecorder | undefined;
  tenantId: string;
  runId: string;
  attempt: number;
}

/** One target's capture: the patch the check sprite takes, the patch a failed-run draft takes, and the specs to validate. */
export interface OpenSpecCapture {
  captured: VerifiedPatch;
  /** docs/specs/openspec.md. A failed-run draft carries the change unarchived. */
  lastPatch: VerifiedPatch;
  /** The main specs the archive wrote, which the check sprite validates. Empty without a change. */
  capabilities: string[];
}

/** The change of a repository, matched without regard to case. */
export const openSpecChangeOf = (changes: readonly OpenSpecChange[] | undefined, repository: string): OpenSpecChange | null =>
  changes?.find((change) => change.repository.toLowerCase() === repository.toLowerCase()) ?? null;

const defect = async (context: OpenSpecCaptureContext, repository: string, step: "render" | "archive" | "validate", error: unknown): Promise<never> => {
  const message = context.redactor.redactText(error instanceof Error ? error.message : String(error)).slice(0, 2000);
  await recordRunEvent(context.events, {
    tenantId: context.tenantId,
    subject: { runId: context.runId },
    stage: "IMPLEMENTING",
    attempt: context.attempt,
    role: null,
    kind: "openspec_failed",
    message: `Factoree could not ${step} the OpenSpec change of ${repository}: ${message}`,
    detail: { repository, step, error: message },
    idempotencyKey: `run:${context.runId}:openspec:${step}:${String(context.attempt)}:${repository}`,
  });
  throw ApplicationFailure.create({
    message: `Factoree could not ${step} the OpenSpec change of ${repository}. This is a Factoree defect, and it spent no repair. ${message}`,
    type: OPENSPEC_DEFECT_TYPE,
    nonRetryable: true,
  });
};

/**
 * docs/specs/openspec.md. Captures one target of the work sprite. With a frozen OpenSpec change it
 * first refuses an `openspec/` the implementer changed, then renders the change, captures it
 * unarchived for a failed-run draft, archives it and captures the patch the check sprite takes.
 * The work sprite then holds `openspec/` as the implementer left it, so the next attempt and the
 * reviewer's capture start from the same tree.
 */
export const captureWithOpenSpec = async (
  context: OpenSpecCaptureContext,
  patchDependencies: PatchDependencies,
  ref: SandboxRef,
  target: { repository: string; path: string; baseSha: string },
  change: OpenSpecChange | null,
): Promise<OpenSpecCapture> => {
  const capture = () => capturePatch(patchDependencies, { ref, primaryPath: target.path, baseSha: target.baseSha });
  if (change === null) {
    const captured = await capture();
    return { captured, lastPatch: captured, capabilities: [] };
  }
  let render;
  try {
    render = await renderInWorkSprite(context.sandbox, ref, target.path, change);
  } catch (error) {
    if (!(error instanceof OpenSpecWorkspaceError)) throw error;
    return await defect(context, target.repository, "render", error);
  }
  if ("edited" in render) {
    await recordRunEvent(context.events, {
      tenantId: context.tenantId,
      subject: { runId: context.runId },
      stage: "IMPLEMENTING",
      attempt: context.attempt,
      role: "implementer",
      kind: "openspec_edit",
      message: `The implementer changed openspec/ in ${target.repository}. Factoree writes the OpenSpec change itself, so the attempt repairs.`,
      detail: { repository: target.repository },
      idempotencyKey: `run:${context.runId}:openspec:edit:${String(context.attempt)}:${target.repository}`,
    });
    throw ApplicationFailure.create({
      message: `The implementer changed openspec/ in ${target.repository}.`,
      type: OPENSPEC_EDIT_TYPE,
      nonRetryable: true,
      details: [
        [
          `You changed openspec/ in ${target.repository}. Factoree writes the OpenSpec change from the frozen contract, and no agent may change openspec/. ` +
            "Put every file under openspec/ back as it was before your session.",
        ],
      ],
    });
  }
  try {
    const lastPatch = await capture();
    try {
      await render.archive();
    } catch (error) {
      if (!(error instanceof OpenSpecWorkspaceError)) throw error;
      return await defect(context, target.repository, "archive", error);
    }
    const captured = await capture();
    return { captured, lastPatch, capabilities: render.rendered.capabilities };
  } finally {
    await render.restore();
  }
};

/** docs/specs/openspec.md. The check sprite validates each main spec the archive wrote. A failure is a Factoree defect. */
export const validateOpenSpecInCheckSprite = async (context: OpenSpecCaptureContext, ref: SandboxRef, repository: string, path: string, capabilities: string[]): Promise<void> => {
  if (capabilities.length === 0) return;
  try {
    await validateInCheckSprite(context.sandbox, ref, path, capabilities);
  } catch (error) {
    if (!(error instanceof OpenSpecWorkspaceError)) throw error;
    await defect(context, repository, "validate", error);
  }
};
