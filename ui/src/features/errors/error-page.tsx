import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { useState, type ReactNode } from "react";
import { readProductionErrorOptions, readProductionErrorQueryKey } from "@/api/@tanstack/react-query.gen";
import { chooseErrorRepository, createErrorIssue, dismissProductionError } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import { Field, Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, PageHeader, Section, SkeletonCard, Stack } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { formatCost } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { CHOSEN, DEPLOY, MATCH, numberOf, shortClass, STATE, TOOL, type ErrorDetail, type Investigation } from "./error-format";

const POLL_MS = 10_000;

/** docs/specs/error-watch.md. One production error: its evidence, its investigations and what a person can do. */
export function ErrorPage({ errorId, ws }: { errorId: string; ws?: string }) {
  const me = useMe();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const error = useQuery({
    ...readProductionErrorOptions({ path: { id: errorId }, query: { linearWorkspaceId } }),
    enabled: Boolean(workspace),
    refetchInterval: (q) => (q.state.data?.state === "investigating" || q.state.data?.state === "waiting" ? POLL_MS : false),
  });
  const crumb = (
    <Link to="/errors" search={ws ? { ws } : {}} className="hover:text-body">
      errors
    </Link>
  );
  if (!workspace) {
    return (
      <>
        <PageHeader crumb={crumb} title="Error" />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  if (error.isPending) {
    return (
      <Stack>
        <SkeletonCard label="Loading the error" fields={6} />
        <SkeletonCard fields={3} />
      </Stack>
    );
  }
  if (error.isError) {
    return (
      <>
        <PageHeader crumb={crumb} title="Error" />
        <ErrorAlert error={error.error} title="The error did not load" />
      </>
    );
  }
  const data = error.data;
  const state = STATE[data.state];
  return (
    <>
      <PageHeader
        crumb={
          <>
            {crumb} / {data.id.slice(0, 8)}
          </>
        }
        title={<PreviewTitle features={["error-watch"]}>{shortClass(data.errorClass)}</PreviewTitle>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={state.tone}>{state.label}</Badge>
            <span>
              {data.productName}
              {data.service ? ` · ${data.service}` : ""}
            </span>
          </span>
        }
      />
      <Stack>
        <Decision error={data} linearWorkspaceId={linearWorkspaceId} canEdit={workspace.admin} />
        <Section title="Summary">
          <KeyValue
            items={[
              { label: "Class", value: data.errorClass },
              { label: "Message", prose: true, value: data.message ?? "Gone after its retention" },
              { label: "Repository", prose: true, value: data.repositoryFullName === null ? "—" : `${data.repositoryFullName}${data.repositoryMatch ? `, ${MATCH[data.repositoryMatch]}` : ""}` },
              ...(data.chosenAs ? [{ label: "Chosen as", prose: true, value: CHOSEN[data.chosenAs] }] : []),
              { label: "Events, 14 days", value: numberOf(data.events) },
              { label: "Users", value: numberOf(data.users) },
              { label: "First event", prose: true, value: formatDate(data.firstSeenAt) },
              { label: "Last event", prose: true, value: formatDate(data.lastSeenAt) },
              {
                label: "Tool",
                prose: true,
                value: data.url ? (
                  <a href={data.url} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">
                    Open in {TOOL[data.tool]} <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                ) : (
                  TOOL[data.tool]
                ),
              },
              { label: "Cost", value: data.costUsd === 0 ? "—" : formatCost(data.costUsd) },
            ]}
          />
        </Section>
        <Section title="Investigations" description="An investigator reads the code at the deployed commit. Factoree checks each cited line, and runs the reproduction itself.">
          {data.investigations.length === 0 ? (
            <Empty>No investigation ran yet.</Empty>
          ) : (
            <ul className="-my-4 divide-y divide-hairline">
              {data.investigations.map((investigation) => (
                <li key={investigation.id} className="py-4">
                  <InvestigationView investigation={investigation} />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="Error evidence" description="The newest event that Factoree read, without its secrets. It leaves after the retro data retention.">
          {data.details === null ? (
            <Empty>Factoree holds no event of this error.</Empty>
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              <Text title="Stack trace" text={data.details.stackTrace} />
              <Text title="Facts" text={data.details.facts} />
              <Text title="Trace" text={data.details.trace} />
              <Text title="Logs" text={data.details.logs} />
            </div>
          )}
        </Section>
      </Stack>
    </>
  );
}

function Text({ title, text }: { title: string; text: string | null }) {
  if (text === null || text === "") return null;
  return (
    <div className="min-w-0">
      <p className="t-label mb-1.5">{title}</p>
      <Pre>{text}</Pre>
    </div>
  );
}

const Pre = ({ children }: { children: ReactNode }) => (
  <pre className="max-h-96 overflow-auto rounded-control border border-hairline bg-canvas p-3 font-mono text-xs break-words whitespace-pre-wrap text-body">{children}</pre>
);

/** What the error waits for from a person. */
function Decision({ error, linearWorkspaceId, canEdit }: { error: ErrorDetail; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [repository, setRepository] = useState("");
  const [dismissing, setDismissing] = useState(false);
  const path = { id: error.id };
  const onSuccess = (data: ErrorDetail) => {
    setDismissing(false);
    qc.setQueryData(readProductionErrorQueryKey({ path, query: { linearWorkspaceId } }), data);
    void qc.invalidateQueries({ predicate: (query) => (query.queryKey[0] as { _id?: string } | undefined)?._id === "listProductionErrors" });
  };
  const choose = useMutation({ mutationFn: async () => (await chooseErrorRepository({ path, body: { linearWorkspaceId, repository }, throwOnError: true })).data, onSuccess });
  const create = useMutation({ mutationFn: async () => (await createErrorIssue({ path, body: { linearWorkspaceId }, throwOnError: true })).data, onSuccess });
  const dismiss = useMutation({ mutationFn: async () => (await dismissProductionError({ path, body: { linearWorkspaceId }, throwOnError: true })).data, onSuccess });

  if (error.state === "investigating" || error.state === "issue" || error.state === "dismissed") return null;
  const inconclusive = error.state === "inconclusive";
  return (
    <Section
      title={error.state === "choose_repository" ? "Choose a repository" : inconclusive ? "Decide" : "State"}
      description={
        error.state === "choose_repository"
          ? "Factoree found no repository for this error, so no investigation starts."
          : inconclusive
            ? "The investigation named no cause. Create the issue yourself, or dismiss the error. Factoree delegates nothing."
            : error.state === "waiting"
              ? (error.waitReason ?? "The investigation starts soon.")
              : error.state === "seen"
                ? "This error has too few events. Factoree counts it."
                : "The reproduction fails at the deployed commit and passes on the default branch. The next deploy brings the fix."
      }
    >
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-3">
          {error.state === "choose_repository" ? (
            <>
              <Field label="Repository" className="w-80 max-w-full">
                {(props) => (
                  <Select {...props} value={repository} onChange={(event) => setRepository(event.target.value)}>
                    <option value="">Choose…</option>
                    {error.repositories.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Button variant="primary" disabled={repository === "" || choose.isPending} onClick={() => choose.mutate()}>
                {choose.isPending ? "Saving…" : "Use this repository"}
              </Button>
            </>
          ) : null}
          {inconclusive ? (
            <Button variant="primary" disabled={create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? "Creating…" : "Create issue"}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setDismissing(true)}>
            Dismiss
          </Button>
        </div>
      ) : (
        <p className="t-hint">A workspace admin decides.</p>
      )}
      <ErrorAlert error={choose.error ?? create.error} className="mt-3" />
      <Confirm open={dismissing} title="Dismiss this error?" confirmLabel="Dismiss" mutation={dismiss} onCancel={() => setDismissing(false)} onConfirm={() => dismiss.mutate()}>
        Factoree starts no investigation for it. The error in {TOOL[error.tool]} does not change.
      </Confirm>
    </Section>
  );
}

const RUN_RESULT = { failed: "failed", passed: "passed", blocked: "did not run" } as const;

function outcomeOf(investigation: Investigation): { label: string; tone: "accent" | "success" | "warning" | "danger" } {
  if (investigation.status === "running") return { label: "Running", tone: "accent" };
  if (investigation.status === "failed") return { label: "Failed", tone: "danger" };
  if (investigation.outcome === "cause") return investigation.reproduced ? { label: "Cause, reproduced", tone: "success" } : { label: "Cause, not reproduced", tone: "accent" };
  if (investigation.outcome === "fixed_on_default_branch") return { label: "Fixed on the default branch", tone: "success" };
  return { label: "Inconclusive", tone: "warning" };
}

function InvestigationView({ investigation }: { investigation: Investigation }) {
  const outcome = outcomeOf(investigation);
  const { reproduction } = investigation;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={outcome.tone}>{outcome.label}</Badge>
        <span className="t-hint">
          {formatDate(investigation.startedAt)} · {[investigation.runner, investigation.model, investigation.effort].filter(Boolean).join(" · ") || "no session yet"}
          {investigation.costUsd === null ? "" : ` · ${formatCost(investigation.costUsd)}`}
          {investigation.baseSha === null ? "" : ` · ${investigation.repositoryFullName}@${investigation.baseSha.slice(0, 7)}`}
        </span>
      </div>
      {investigation.reason ? <p className="text-sm whitespace-pre-wrap text-body">{investigation.reason}</p> : null}
      {investigation.cause ? (
        <div className="min-w-0">
          <p className="t-label mb-1.5">Cause that the investigator named</p>
          <p className="text-sm whitespace-pre-wrap text-ink">{investigation.cause}</p>
        </div>
      ) : null}
      {investigation.citations.length > 0 ? (
        <div className="min-w-0">
          <p className="t-label mb-1.5">Cited lines, checked by Factoree</p>
          <Pre>{investigation.citations.map((citation) => `${citation.file}:${citation.line}  ${citation.text}`).join("\n")}</Pre>
        </div>
      ) : null}
      {reproduction ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="t-label">Reproduction</p>
          {reproduction.runs.length === 0 ? <p className="t-hint">It did not run.</p> : null}
          <ul className="flex flex-col gap-1.5">
            {reproduction.runs.map((run, index) => (
              <li key={index} className="text-sm text-body">
                Run {index + 1} at <code className="font-mono">{run.sha.slice(0, 7)}</code>: {RUN_RESULT[run.result]}
                {run.result === "failed" ? (run.holdsClass ? ", and its output holds the error class" : ", and its output does not hold the error class") : ""}.
                <span className="t-hint line-clamp-3 break-words">{run.reason}</span>
              </li>
            ))}
          </ul>
          <details>
            <summary className="link cursor-pointer text-sm">Show the check</summary>
            <div className="mt-2 flex flex-col gap-2">
              <Pre>{JSON.stringify(reproduction.entry, null, 2)}</Pre>
              {reproduction.testFile ? <Text title={reproduction.testFile.path} text={reproduction.testFile.content} /> : null}
            </div>
          </details>
        </div>
      ) : null}
      {investigation.linearIssueUrl ? (
        <p className="text-sm text-body">
          <a href={investigation.linearIssueUrl} target="_blank" rel="noreferrer" className="link t-value">
            {investigation.linearIssueIdentifier}
          </a>{" "}
          created by {investigation.issueCreatedBy ?? "Factoree"}
          {investigation.delegated ? " and delegated to Factoree" : ", and not delegated"}
          {investigation.issueClosedAt ? `, closed ${formatDate(investigation.issueClosedAt)}` : ""}.
        </p>
      ) : null}
      {investigation.measurements.map((measurement) => (
        <p key={measurement.at} className="flex flex-wrap items-center gap-2 text-sm text-body">
          <Badge tone={DEPLOY[measurement.result].tone}>{DEPLOY[measurement.result].label}</Badge>
          {measurement.before === null || measurement.after === null
            ? "Factoree did not check the events after the deploy."
            : `${numberOf(measurement.before)} events in the 24 hours before the deploy, ${numberOf(measurement.after)} in the 24 hours after it.`}
        </p>
      ))}
      {investigation.followUpStarted ? <p className="t-hint">Factoree started its one follow-up run for this error.</p> : null}
    </div>
  );
}
