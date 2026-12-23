import type { Logger } from "~/telemetry/logger.js";
import { PRODUCTION_ERROR_LABEL, type ErrorInvestigationRecord, type ProductionErrorRecord } from "./error-watch.js";
import { errorIssueDescription, errorIssueTitle } from "./issue-text.js";
import { TOOL_LABELS } from "./source-settings.js";

/** The issues of production errors. Each id is a UUID from Factoree, so a repeated call finds the first issue or comment. */
export interface ErrorIssuePort {
  createIssue(input: { id: string; teamId: string; title: string; description: string; delegate: boolean; labels: readonly string[] }): Promise<{ id: string; identifier: string; url: string }>;
  comment(input: { id: string; issueId: string; body: string }): Promise<void>;
}

export interface ErrorIssueStore {
  previousIssue(investigationId: string, errorId: string): Promise<{ identifier: string; url: string } | null>;
  recordIssue(investigationId: string, issue: { id: string; identifier: string; url: string; createdBy: string | null; delegated: boolean }, now: Date): Promise<void>;
}

/**
 * docs/specs/error-watch.md. The one Linear issue of an investigation, from Factoree or from a person.
 * The id of the investigation is the id of the issue, so a repeated call finds the first issue.
 */
export const createProductionErrorIssue = async (
  dependencies: { errors: ErrorIssueStore; linear: Pick<ErrorIssuePort, "createIssue">; logger: Logger; now: Date },
  input: { investigation: ErrorInvestigationRecord; error: ProductionErrorRecord; teamId: string; delegate: boolean; createdBy: string | null },
): Promise<{ id: string; identifier: string; url: string }> => {
  const { investigation, error } = input;
  const issue = await dependencies.linear.createIssue({
    id: investigation.id,
    teamId: input.teamId,
    title: errorIssueTitle(error.errorClass, error.service),
    description: errorIssueDescription({
      toolLabel: TOOL_LABELS[error.tool],
      errorClass: error.errorClass,
      service: error.service,
      message: error.message,
      url: error.url,
      events: error.events,
      users: error.users,
      firstSeenAt: error.firstSeenAt,
      lastSeenAt: error.lastSeenAt,
      repositoryFullName: investigation.repositoryFullName,
      sha: investigation.baseSha,
      cause: investigation.cause,
      reason: investigation.reason,
      citations: investigation.citations,
      reproduced: investigation.reproduced,
      details: error.details,
      previousIssue: await dependencies.errors.previousIssue(investigation.id, error.id),
    }),
    delegate: input.delegate,
    labels: [PRODUCTION_ERROR_LABEL],
  });
  await dependencies.errors.recordIssue(investigation.id, { ...issue, createdBy: input.createdBy, delegated: input.delegate }, dependencies.now);
  dependencies.logger.info("production error issue created", {
    tenant_id: investigation.tenantId,
    product_id: investigation.productId,
    investigation_id: investigation.id,
    issue: issue.identifier,
    delegated: input.delegate,
    step: "error_watch",
  });
  return issue;
};
