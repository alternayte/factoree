import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  getProductCostOptions,
  getRunOptions,
  getRunQueryKey,
  listRunArtifactsOptions,
  listRunContextSearchOptions,
  listRunEventsOptions,
  listRunTranscriptsOptions,
} from "@/api/@tanstack/react-query.gen";
import { Diagnosis, EventList } from "./run-events";
import { publishRunDraft, stopRun } from "@/api/sdk.gen";
import type { GetRunResponse, ListRunArtifactsResponse, ListRunContextSearchResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import {
  Alert,
  Badge,
  Empty,
  ErrorAlert,
  KeyValue,
  Loading,
  PageHeader,
  Section,
  Skeleton,
  SkeletonCard,
  TableCard,
} from "@/components/layout";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { LinearTokenAlert } from "@/features/workspaces/linear-token-alert";
import { pickWorkspace } from "@/lib/workspace";
import { formatBytes } from "@/features/retro/retro-format";
import {
  formatCost,
  formatUsd,
  formatDuration,
  formatTokens,
  issueIdentifier,
  statusTone,
  isOpenBlocker,
  pullRequestLabel,
  pullRequestTone,
  temporalWorkflowUrl,
  waitsWithoutWorkflow,
} from "./run-format";
import { PreviewBadge, PreviewTitle } from "@/components/preview-badge";

type Run = GetRunResponse;

/** How long the page polls for the draft pull request after it asked for one. */
const DRAFT_POLL_MS = 5 * 60_000;

/** docs/specs/run-visibility.md. One run: why it ended, where its time went and what it cost. */
export function RunPage({ runId, ws }: { runId: string; ws?: string }) {
  const me = useMe();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  // Issue #45. True once this page sent a stop, so it polls even when the stop record is late.
  const [stopSent, setStopSent] = useState(false);
  // docs/specs/draft-of-failed-run.md. When this page asked for a draft, so it polls until the draft opens.
  const [draftSentAt, setDraftSentAt] = useState<number | null>(null);
  const run = useQuery({
    ...getRunOptions({ path: { id: runId }, query: { linearWorkspaceId: workspace?.linearWorkspaceId ?? "" } }),
    enabled: Boolean(workspace),
    // A stopped run polls until it ends, so a stop that takes time to reach the activity shows.
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && draftSentAt !== null && data.status !== "DRAFT_PUBLISHED" && Date.now() - draftSentAt < DRAFT_POLL_MS) return 3000;
      return data && !data.terminal && (stopSent || data.stopRequestedAt !== null) ? 3000 : false;
    },
  });
  const back = (
    <Link to="/runs" search={ws ? { ws } : {}} className="hover:text-body">
      runs
    </Link>
  );
  if (!workspace) {
    return (
      <>
        <PageHeader crumb={back} title="Run" />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  if (run.isPending) {
    return (
      <Loading label="Loading the run" className="mb-6">
        <Skeleton className="h-2.5 w-28" />
        <Skeleton className="mt-3 h-5 w-64" />
        <SkeletonCard fields={4} />
      </Loading>
    );
  }
  if (run.isError) {
    return (
      <>
        <PageHeader crumb={back} title="Run" />
        <ErrorAlert error={run.error} title="The run did not load" />
      </>
    );
  }
  return (
    <>
    <LinearTokenAlert workspace={workspace} />
    <RunDetail
      run={run.data}
      crumb={back}
      admin={workspace.admin}
      workspaceId={workspace.linearWorkspaceId}
      temporalNamespace={me.data?.temporalNamespace ?? "default"}
      opensTemporal={me.data?.operatorAdmin ?? false}
      stopping={!run.data.terminal && (stopSent || run.data.stopRequestedAt !== null)}
      onStopped={() => setStopSent(true)}
      draftSent={draftSentAt !== null && run.data.status !== "DRAFT_PUBLISHED"}
      onDraftSent={() => setDraftSentAt(Date.now())}
    />
    </>
  );
}

function RunDetail({
  run,
  crumb,
  admin,
  workspaceId,
  temporalNamespace,
  opensTemporal,
  stopping,
  onStopped,
  draftSent,
  onDraftSent,
}: {
  run: Run;
  crumb: React.ReactNode;
  admin: boolean;
  workspaceId: string;
  temporalNamespace: string;
  /** The Temporal UI shows every workspace, so only an admin of the setup workspace opens it. */
  opensTemporal: boolean;
  stopping: boolean;
  onStopped: () => void;
  draftSent: boolean;
  onDraftSent: () => void;
}) {
  const identifier = issueIdentifier(run.workItemUrl);
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const stop = useMutation({
    mutationFn: async () =>
      stopRun({ path: { id: run.id }, body: { linearWorkspaceId: workspaceId }, throwOnError: true }),
    onSuccess: () => {
      setConfirming(false);
      onStopped();
      void qc.invalidateQueries({
        queryKey: getRunQueryKey({ path: { id: run.id }, query: { linearWorkspaceId: workspaceId } }),
      });
    },
  });
  // docs/specs/draft-of-failed-run.md. A workspace admin publishes the last patch of a failed run as a draft.
  const [confirmingDraft, setConfirmingDraft] = useState(false);
  const draft = useMutation({
    mutationFn: async () =>
      publishRunDraft({ path: { id: run.id }, body: { linearWorkspaceId: workspaceId }, throwOnError: true }),
    onSuccess: () => {
      setConfirmingDraft(false);
      onDraftSent();
      void qc.invalidateQueries({
        queryKey: getRunQueryKey({ path: { id: run.id }, query: { linearWorkspaceId: workspaceId } }),
      });
    },
  });
  const hours = run.sandboxRetentionHours;
  return (
    <>
      <PageHeader
        actions={
          // Issue #45. A workspace admin stops a run that has not ended. The badge shows the stop until the run ends.
          admin && !run.terminal && !stopping ? (
            <Button variant="danger" onClick={() => setConfirming(true)}>
              Stop run
            </Button>
          ) : admin && run.draftQualifies && !draftSent ? (
            <span className="flex items-center gap-2">
              <PreviewBadge features={["draft-of-failed-run"]} />
              <Button onClick={() => setConfirmingDraft(true)}>Publish as draft</Button>
            </span>
          ) : null
        }
        crumb={
          <>
            {crumb} / {identifier ?? run.id.slice(0, 8)}
          </>
        }
        title={run.workItemTitle ?? "Untitled run"}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(run.status)}>{run.status}</Badge>
            {stopping ? <Badge tone="neutral">Stopping…</Badge> : null}
            {draftSent ? <Badge tone="neutral">Publishing the draft…</Badge> : null}
            {run.failureReason ? <span className="font-mono text-xs">{run.failureReason}</span> : null}
            <span>{run.productName}</span>
          </span>
        }
      />
      {run.followUpOfRunId ? (
        <Alert tone="info" className="mb-4">
          This run follows up a failed run.{" "}
          <Link to="/runs/$runId" params={{ runId: run.followUpOfRunId }} search={{ ws: workspaceId }} className="link">
            Open the failed run
          </Link>
        </Alert>
      ) : null}
      {run.recoveryOfRunId ? (
        // docs/specs/unattended-runs.md. The failed run and its recovery run link each other.
        <Alert tone="info" className="mb-4" title={<PreviewTitle features={["unattended-runs"]}>Recovery run</PreviewTitle>}>
          This run recovers a failed run. No human started it.{" "}
          <Link to="/runs/$runId" params={{ runId: run.recoveryOfRunId }} search={{ ws: workspaceId }} className="link">
            Open the failed run
          </Link>
        </Alert>
      ) : null}
      {run.recoveryRunId ? (
        <Alert tone="info" className="mb-4" title={<PreviewTitle features={["unattended-runs"]}>Recovery run</PreviewTitle>}>
          Factoree planned one recovery run after this failure.{" "}
          <Link to="/runs/$runId" params={{ runId: run.recoveryRunId }} search={{ ws: workspaceId }} className="link">
            Open the recovery run
          </Link>
        </Alert>
      ) : null}
      {run.status === "WAITING_FOR_RECOVERY" ? (
        <Alert tone="info" className="mb-4" title="Waiting to start">
          <p>
            Factoree starts this run within a minute, or 10 minutes after the failed run when the model provider was
            unreachable. A stop or a reply in Linear cancels it.
          </p>
        </Alert>
      ) : null}
      {run.status === "WAITING_FOR_UPDATE" ? (
        // docs/specs/drain-mode.md. The sweep starts the run within a minute of the end of drain mode.
        <Alert tone="info" className="mb-4" title="Waiting for the update">
          <p>Drain mode is on: Factoree updates to a new release. It starts this run when the update ends.</p>
        </Alert>
      ) : null}
      {run.status === "WAITING_FOR_BUDGET" ? <BudgetWait productId={run.productId} workspaceId={workspaceId} admin={admin} /> : null}
      {run.status === "WAITING_FOR_BLOCKERS" ? (
        // docs/specs/blocked-by-wait.md. Factoree starts the run within a minute of the last open blocker completing.
        <Alert tone="info" className="mb-4" title="Waiting for blockers">
          {run.blockers === null ? (
            <p>Factoree could not read the blockers of this issue from Linear. It reads them again every minute.</p>
          ) : (
            <>
              <p>
                Factoree starts this run when every blocker is completed or canceled. Remove the relation in Linear to
                start now.
              </p>
              <ul className="mt-2 space-y-1">
                {run.blockers.map((blocker) => (
                  <li key={blocker.identifier} className="flex flex-wrap items-center gap-2">
                    {blocker.url ? (
                      <a className="link font-mono" href={blocker.url} target="_blank" rel="noreferrer">
                        {blocker.identifier}
                      </a>
                    ) : (
                      <span className="font-mono">{blocker.identifier}</span>
                    )}
                    <Badge tone={isOpenBlocker(blocker) ? "accent" : "success"}>{blocker.state}</Badge>
                    {blocker.pullRequestUrls.map((url) => (
                      <a key={url} className="link" href={url} target="_blank" rel="noreferrer">
                        Pull request {pullRequestLabel(url)}
                      </a>
                    ))}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Alert>
      ) : null}
      {run.diagnosis ? (
        <Diagnosis diagnosis={run.diagnosis} className="mb-4" />
      ) : run.failureMessage ? (
        <Alert tone="warning" className="mb-4" title="Why the run ended">
          {run.failureMessage}
        </Alert>
      ) : null}
      {run.finalResponse ? (
        // A REPORTED or ANSWERED run posts this text to Linear, and it is often all the run did.
        <Section
          title={run.status === "ANSWERED" ? "Answer" : "Report"}
          description="The final response Factoree posted to the Linear agent session."
          className="mb-4"
        >
          <div className="whitespace-pre-wrap break-words text-sm text-body">{run.finalResponse}</div>
        </Section>
      ) : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:items-start">
        <Section title="Run" className="lg:col-span-1">
          <KeyValue
            items={[
              { label: "Duration", value: formatDuration(run.durationMs) },
              { label: "Waited", value: run.waitedMs > 0 ? formatDuration(run.waitedMs) : "—" },
              { label: "Sandbox provider", value: run.sandboxProvider ?? "—" },
              { label: "Cost", value: formatCost(run.costUsd) },
              {
                label: "Repairs",
                value: `${run.repairCount}${run.repairLimit === null ? "" : ` of ${run.repairLimit}`}`,
              },
              { label: "Autonomy", value: run.autonomyLevel },
              { label: "Started", value: formatDate(run.createdAt) },
              { label: "Ended", value: run.completedAt ? formatDate(run.completedAt) : "—" },
              ...(run.stopSource
                ? [
                    {
                      label: "Stopped from",
                      prose: true,
                      value:
                        run.stopSource === "factoree_ui"
                          ? `Factoree UI${run.stopRequestedBy ? ` by ${run.stopRequestedBy}` : ""}`
                          : "Linear",
                    },
                  ]
                : []),
              ...(run.draftSource
                ? [
                    {
                      label: "Draft asked from",
                      prose: true,
                      value: `${run.draftSource === "factoree_ui" ? "Factoree UI" : "Linear"}${run.draftRequestedBy ? ` by ${run.draftRequestedBy}` : ""}`,
                    },
                  ]
                : []),
              ...(run.skillResolutionId
                ? [
                    {
                      label: "Skills",
                      value: <code>{`${run.skillRegistrySet ?? "all"} @ ${run.skillResolutionId.slice(0, 12)}`}</code>,
                    },
                  ]
                : []),
            ]}
          />
          <Targets run={run} />
          <div className="mt-4 flex flex-wrap gap-3 text-sm">
            {run.workItemUrl ? (
              <a className="link" href={run.workItemUrl} target="_blank" rel="noreferrer">
                Linear issue
              </a>
            ) : null}
            {/* docs/specs/blocked-by-wait.md. A waiting run has no workflow yet, so the link would find nothing. */}
            {opensTemporal && !waitsWithoutWorkflow(run.status) ? (
              <a className="link" href={temporalWorkflowUrl(temporalNamespace, run.temporalWorkflowId)} target="_blank" rel="noreferrer">
                Workflow in Temporal
              </a>
            ) : null}
          </div>
        </Section>
        <Section
          title={<PreviewTitle features={["run-speed", "early-review-sprite"]}>Stages</PreviewTitle>}
          description="Each stage of the run, in order, with the attempt it served."
          className="lg:col-span-2"
        >
          <StageTimeline run={run} />
        </Section>
      </div>
      {run.decisions.length > 0 ? (
        <Section title="Decisions" description="Each choice that Factoree made without a person, with its reason." className="mt-4">
          <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
            {run.decisions.map((decision) => (
              <li key={decision} className="break-words">
                {decision}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section
        title={<PreviewTitle features={["run-diagnostics"]}>Events</PreviewTitle>}
        description="Each fault and each Factoree decision, in order, with the output tail and the egress facts of a fault."
        className="mt-4"
      >
        <RunEvents runId={run.id} workspaceId={workspaceId} />
      </Section>
      <Section title={<PreviewTitle features={["agent-session-usage-and-hangs", "agent-reattach"]}>Agent sessions</PreviewTitle>} className="mt-4">
        <Sessions run={run} />
      </Section>
      <Section
        title={<PreviewTitle features={["read-transcripts"]}>Transcripts</PreviewTitle>}
        description="Each kept agent session, redacted. The attempt counts the kept transcripts of the role, so a continued session has more than one."
        className="mt-4"
      >
        <RunTranscripts runId={run.id} productId={run.productId} workspaceId={workspaceId} admin={admin} terminal={run.terminal} />
      </Section>
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
        <Section title={<PreviewTitle features={["check-faults", "proof-without-a-page"]}>Assertions</PreviewTitle>} description="The result of each frozen assertion in each attempt.">
          <Assertions run={run} />
        </Section>
        <Section title="Review findings">
          <Findings run={run} />
        </Section>
      </div>
      <Section
        title={<PreviewTitle features={["refiner-context-search"]}>Context search</PreviewTitle>}
        description="What the refiner looked for in the product's context sources, what it read, and which reads reach the implementer."
        className="mt-4"
      >
        <ContextSearch runId={run.id} workspaceId={workspaceId} />
      </Section>
      <Section
        title={<PreviewTitle features={["s3-object-store"]}>Artifacts</PreviewTitle>}
        description="Each stored artifact of the run: its kind, its store, its size and its SHA-256."
        className="mt-4"
      >
        <RunArtifacts runId={run.id} workspaceId={workspaceId} />
      </Section>
      {run.skills.length > 0 || run.skillProposals.length > 0 ? (
        <Section title={<PreviewTitle features={["skill-registry"]}>Skills</PreviewTitle>} className="mt-4">
          <Skills run={run} />
        </Section>
      ) : null}
      <Confirm
        open={confirming}
        title="Stop this run?"
        confirmLabel="Stop run"
        mutation={stop}
        onCancel={() => {
          setConfirming(false);
          stop.reset();
        }}
        onConfirm={() => stop.mutate()}
      >
        {waitsWithoutWorkflow(run.status) ? (
          <p>
            The run has not started, so no agent or sandbox exists. The Run ends as Cancelled, and Factoree does not start
            it later. Delegate the issue again to start a new one.
          </p>
        ) : (
          <p>
            Factoree stops the agents and the checks, and the Run ends as Cancelled. A cancelled run takes no reply;
            delegate the issue again to start a new one. Work so far stays in the retained sandbox for {hours}{" "}
            {hours === 1 ? "hour" : "hours"}.
          </p>
        )}
        <ErrorAlert error={stop.error} className="mt-3" />
      </Confirm>
      <Confirm
        open={confirmingDraft}
        title="Publish this run as a draft?"
        confirmLabel="Publish as draft"
        confirmVariant="primary"
        mutation={draft}
        onCancel={() => {
          setConfirmingDraft(false);
          draft.reset();
        }}
        onConfirm={() => draft.mutate()}
      >
        <p>
          Factoree publishes the last patch of this run as a draft pull request on its base SHA. The checks did not pass,
          so the body lists what failed, and only a human marks it ready. The run ends as Draft published and the Linear
          issue keeps its state.
        </p>
        <ErrorAlert error={draft.error} className="mt-3" />
      </Confirm>
    </>
  );
}

/** docs/specs/change-sets.md. Each repository of the run with its base, its pull request and its status. */
export function Targets({ run }: { run: Run }) {
  if (run.targets.length === 0) return null;
  const pullRequestName = run.status === "DRAFT_PUBLISHED" ? "Draft pull request" : "Pull request";
  return (
    <ul className="mt-4 flex flex-col gap-3 text-sm">
      {run.targets.map((target) => (
        <li key={target.repositoryFullName}>
          <div className="font-mono text-xs">{target.repositoryFullName}</div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="text-mute">
              Base {target.baseSha ? <code>{target.baseSha.slice(0, 12)}</code> : "—"}
            </span>
            {target.pullRequestUrl ? (
              <a className="link" href={target.pullRequestUrl} target="_blank" rel="noreferrer">
                {pullRequestName} {pullRequestLabel(target.pullRequestUrl)}
              </a>
            ) : (
              <span className="text-mute">No pull request</span>
            )}
            {target.pullRequestState ? (
              <Badge tone={pullRequestTone(target.pullRequestState)}>{target.pullRequestState}</Badge>
            ) : null}
            {target.mergeOrder !== null ? <span className="text-mute">merge {target.mergeOrder}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** docs/specs/run-diagnostics.md. The run events, one page of up to 200. */
export function RunEvents({ runId, workspaceId }: { runId: string; workspaceId: string }) {
  const events = useQuery(listRunEventsOptions({ path: { id: runId }, query: { linearWorkspaceId: workspaceId, limit: 200 } }));
  if (events.isPending) return <Skeleton className="h-16" />;
  if (events.isError) return <ErrorAlert error={events.error} title="The events could not be read" />;
  return <EventList events={events.data.items} />;
}

type Artifact = ListRunArtifactsResponse["items"][number];

const storeLabel: Record<Artifact["store"], string> = { s3: "object store", linear: "Linear", filesystem: "filesystem" };

/**
 * docs/specs/s3-object-store.md. The stored artifacts of the run. A retention delete keeps the row,
 * so a deleted artifact shows when it went and has no link.
 */
function RunArtifacts({ runId, workspaceId }: { runId: string; workspaceId: string }) {
  const artifacts = useQuery(listRunArtifactsOptions({ path: { id: runId }, query: { linearWorkspaceId: workspaceId } }));
  if (artifacts.isPending) return <Skeleton className="h-16" />;
  if (artifacts.isError) return <ErrorAlert error={artifacts.error} title="The artifacts could not be read" />;
  if (artifacts.data.items.length === 0) return <Empty>No stored artifact.</Empty>;
  return (
    <ul className="flex flex-col divide-y divide-hairline">
      {artifacts.data.items.map((artifact) => (
        <li key={artifact.id} className="flex min-w-0 flex-col gap-1 py-2.5 text-sm first:pt-0 last:pb-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{artifact.kind}</span>
            <Badge>{storeLabel[artifact.store]}</Badge>
            {artifact.bytes !== null ? (
              <span className="font-mono text-xs tabular-nums text-mute">{formatBytes(artifact.bytes)}</span>
            ) : null}
            <span className="font-mono text-xs text-mute" title={artifact.sha256}>
              {artifact.sha256.slice(0, 12)}
            </span>
            <span className="text-xs text-mute">{formatDate(artifact.createdAt)}</span>
          </div>
          {artifact.deletedAt !== null ? (
            <p className="text-mute">
              {artifact.deletedAfterDays === null ? "Deleted" : `Deleted after ${artifact.deletedAfterDays} days`}
            </p>
          ) : (
            <a
              className="link block min-w-0 truncate font-mono text-xs"
              href={artifact.link}
              target="_blank"
              rel="noreferrer"
              title={artifact.link}
            >
              {artifact.link}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * docs/specs/read-transcripts.md. The kept transcripts of the run, or why there is none. Retention
 * deletes the whole record, so the page never claims that a deleted transcript existed (DI-21.595).
 */
export function RunTranscripts({
  runId,
  productId,
  workspaceId,
  admin,
  terminal,
}: {
  runId: string;
  productId: string;
  workspaceId: string;
  admin: boolean;
  terminal: boolean;
}) {
  const transcripts = useQuery(listRunTranscriptsOptions({ path: { id: runId }, query: { linearWorkspaceId: workspaceId } }));
  if (transcripts.isPending) return <Skeleton className="h-16" />;
  if (transcripts.isError) return <ErrorAlert error={transcripts.error} title="The transcripts could not be read" />;
  const { items, keepTranscripts, retentionDays, pastRetention } = transcripts.data;
  if (items.length === 0) {
    const days = `${retentionDays} ${retentionDays === 1 ? "day" : "days"}`;
    return (
      <Empty>
        {!keepTranscripts ? (
          <>
            No transcript is kept. “Keep transcripts” is off for this product.{" "}
            {admin ? "Turn it on" : "A workspace admin can turn it on"} in Retro data on the{" "}
            <Link to="/products/$productId" params={{ productId }} search={{ ws: workspaceId }} className="link">
              product page
            </Link>
            .
          </>
        ) : pastRetention ? (
          `No transcript is left. Factoree deletes a kept transcript after ${days}, and this run ended before that. Factoree cannot tell if one was kept.`
        ) : terminal ? (
          "No transcript is kept. Factoree stores one when an agent session ends while “Keep transcripts” is on."
        ) : (
          "No transcript is kept yet. Factoree stores one when an agent session ends."
        )}
      </Empty>
    );
  }
  return (
    <TableCard>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Role</th>
            <th scope="col" className="text-right">
              Attempt
            </th>
            <th scope="col" className="text-right">
              Size
            </th>
            <th scope="col">Stored</th>
            <th scope="col">Transcript</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.role}-${item.attempt}`}>
              <td>{item.role}</td>
              <td className="t-value text-right">{item.attempt}</td>
              <td className="t-value text-right" title="Compressed">
                {formatBytes(item.bytes)}
              </td>
              <td>{formatDate(item.createdAt)}</td>
              <td>
                <Link
                  to="/runs/$runId/transcripts/$role/$attempt"
                  params={{ runId, role: item.role, attempt: String(item.attempt) }}
                  search={{ ws: workspaceId }}
                  className="link"
                  aria-label={`Open the transcript of ${item.role}, attempt ${item.attempt}`}
                >
                  Open
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableCard>
  );
}

type ContextSearchEntry = ListRunContextSearchResponse["items"][number];

const contextSearchLabel: Record<ContextSearchEntry["kind"], string> = {
  suggestion: "Suggested",
  hit: "Found",
  read: "Read",
  refused: "Refused",
};

/**
 * docs/specs/refiner-context-search.md. The context gateway log of the run: the suggestions of the
 * keyword pass, each search with its hits, each read, and whether the read reaches the implementer.
 */
function ContextSearch({ runId, workspaceId }: { runId: string; workspaceId: string }) {
  const log = useQuery(listRunContextSearchOptions({ path: { id: runId }, query: { linearWorkspaceId: workspaceId } }));
  if (log.isPending) return <Skeleton className="h-16" />;
  if (log.isError) return <ErrorAlert error={log.error} title="The context search could not be read" />;
  const unreachable = log.data.unreachable;
  const notice =
    unreachable === null ? null : (
      <div className="mb-3 flex flex-col gap-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone="warning">Gateway unreachable</Badge>
          <span className="font-mono text-xs text-mute">{unreachable.url}</span>
        </div>
        <p className="text-mute">
          The work sprite could not reach the context gateway, so the refiner ran without it and the suggestions froze as keyword
          hits. Set FACTOREE_SANDBOX_URL to a URL a sandbox reaches. {unreachable.error}
        </p>
      </div>
    );
  if (log.data.items.length === 0) return notice ?? <Empty>The refiner searched no context source.</Empty>;
  return (
    <>
      {notice}
      <ul className="flex flex-col divide-y divide-hairline">
        {log.data.items.map((entry, index) => (
          <li key={`${entry.at}-${index}`} className="flex min-w-0 flex-col gap-1 py-2 text-sm first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone={entry.kind === "refused" ? "warning" : entry.selected === true ? "success" : "neutral"}>
                {entry.selected === true ? "Read, delivered" : contextSearchLabel[entry.kind]}
              </Badge>
              {entry.query !== null && entry.kind === "hit" ? <span className="text-mute">for “{entry.query}”</span> : null}
              {entry.sourceId !== null ? <span className="font-mono text-xs text-mute">{entry.sourceId}</span> : null}
              {entry.bytes !== null ? <span className="font-mono text-xs tabular-nums text-mute">{formatBytes(entry.bytes)}</span> : null}
              <span className="text-xs text-mute">{formatDate(entry.at)}</span>
            </div>
            {entry.title !== null ? (
              <p className="min-w-0 truncate" title={entry.ref ?? undefined}>
                {entry.title}
              </p>
            ) : entry.ref === null && entry.kind === "hit" ? (
              <p className="text-mute">No result.</p>
            ) : null}
            {entry.kind === "refused" && entry.message !== null ? <p className="text-mute">{entry.message}</p> : null}
          </li>
        ))}
      </ul>
    </>
  );
}

export function StageTimeline({ run }: { run: Run }) {
  if (run.stages.length === 0) return <Empty>No stage was recorded.</Empty>;
  const start = Math.min(...run.stages.map((stage) => Date.parse(stage.startedAt)));
  const end = Math.max(...run.stages.map((stage) => Date.parse(stage.endedAt)));
  const span = Math.max(1, end - start);
  return (
    <ol className="flex flex-col gap-1.5">
      {run.stages.map((stage, index) => {
        const from = Date.parse(stage.startedAt);
        const length = Date.parse(stage.endedAt) - from;
        return (
          <li
            key={`${stage.stage}-${stage.attempt}-${index}`}
            className="grid grid-cols-[150px_minmax(0,1fr)_64px] items-center gap-3 text-sm"
          >
            <span className="truncate font-mono text-xs">
              {stage.stage}
              {stage.attempt > 1 ? ` #${stage.attempt}` : ""}
            </span>
            <span className="relative h-2.5 rounded-full bg-hairline">
              <span
                className="absolute inset-y-0 rounded-full bg-accent"
                style={{ left: `${((from - start) / span) * 100}%`, width: `${Math.max(0.5, (length / span) * 100)}%` }}
              />
            </span>
            <span className="t-value text-right text-xs">{formatDuration(length)}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function Sessions({ run }: { run: Run }) {
  if (run.sessions.length === 0) return <Empty>No agent session was recorded.</Empty>;
  const showReasoning = run.sessions.some((session) => (session.reasoningTokens ?? 0) > 0);
  return (
    <TableCard>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Role</th>
            <th scope="col" className="text-right">
              Attempt
            </th>
            <th scope="col">Model</th>
            <th scope="col">Outcome</th>
            <th scope="col" className="text-right">
              Duration
            </th>
            <th scope="col" className="text-right">
              Model time
            </th>
            <th scope="col" className="text-right">
              Tool time
            </th>
            {/* GitHub issue 90. The same token kinds and labels as the Proof Pack. */}
            <th scope="col" className="text-right">
              Uncached input
            </th>
            <th scope="col" className="text-right">
              Cache read
            </th>
            <th scope="col" className="text-right">
              Cache write
            </th>
            <th scope="col" className="text-right">
              Output
            </th>
            {showReasoning ? (
              <th scope="col" className="text-right">
                Reasoning
              </th>
            ) : null}
            <th scope="col" className="text-right">
              Cost
            </th>
          </tr>
        </thead>
        <tbody>
          {run.sessions.map((session, index) => (
            <tr key={`${session.role}-${session.attempt}-${index}`}>
              <td>{session.role}</td>
              <td className="t-value text-right">{session.attempt}</td>
              <td className="t-value">
                {session.model ?? "—"}
                {session.effort ? <span className="text-mute"> · {session.effort}</span> : null}
              </td>
              <td>
                <Badge tone={session.outcome === "finished" ? "success" : "warning"}>{session.outcome}</Badge>
              </td>
              <td className="t-value text-right">{formatDuration(session.durationMs)}</td>
              <td className="t-value text-right">{formatDuration(session.modelMs)}</td>
              <td className="t-value text-right">{formatDuration(session.toolMs)}</td>
              <td className="t-value text-right">{formatTokens(session.inputTokens)}</td>
              <td className="t-value text-right">{formatTokens(session.cacheReadTokens)}</td>
              <td className="t-value text-right">{formatTokens(session.cacheWriteTokens)}</td>
              <td className="t-value text-right">{formatTokens(session.outputTokens)}</td>
              {showReasoning ? <td className="t-value text-right">{formatTokens(session.reasoningTokens)}</td> : null}
              <td className="t-value text-right">
                {/* docs/specs/cost-limits.md. A session with no recorded cost counts as 0 in the cap and the budget. */}
                {session.costUsd === null && session.outcome !== "running" ? (
                  <span className="text-mute">cost unknown</span>
                ) : (
                  formatCost(session.costUsd)
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableCard>
  );
}

/**
 * docs/specs/cost-limits.md. The run waits for the monthly budget of its product. The sweep starts it
 * within a minute of a raise, or when the UTC month turns.
 */
function BudgetWait({ productId, workspaceId, admin }: { productId: string; workspaceId: string; admin: boolean }) {
  const cost = useQuery(getProductCostOptions({ path: { id: productId }, query: { linearWorkspaceId: workspaceId } }));
  const budget = cost.data?.monthlyBudgetUsd ?? null;
  return (
    <Alert tone="warning" className="mb-4" title="Waiting for the budget">
      <p>
        {budget === null || cost.data === undefined
          ? "This product spent its monthly budget. "
          : `This product spent ${formatUsd(cost.data.spentUsd)} of its monthly budget of ${formatUsd(budget)}. `}
        {admin ? (
          <>
            Raise the budget on the{" "}
            <Link to="/products/$productId" params={{ productId }} search={{ ws: workspaceId }} className="link">
              product page
            </Link>
            .{" "}
          </>
        ) : (
          "A workspace admin can raise it on the product page. "
        )}
        Factoree starts this run when the budget is raised
        {cost.data === undefined ? " or when the month ends." : ` or when the month ends on ${cost.data.monthLastDay} UTC.`}
      </p>
    </Alert>
  );
}

const resultTone = (result: string) => (result === "PASS" ? "success" : result === "UNSTABLE" ? "accent" : "warning");

function Assertions({ run }: { run: Run }) {
  if (run.assertions.length === 0) return <Empty>No assertion ran.</Empty>;
  return (
    <ul className="flex flex-col gap-3">
      {run.assertions.map((assertion) => (
        <li key={`${assertion.key}-${assertion.attempt}`} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={resultTone(assertion.result)}>{assertion.result}</Badge>
            <span className="font-mono text-xs">{assertion.key}</span>
            <span className="text-mute">
              attempt {assertion.attempt} · {assertion.method}
            </span>
          </div>
          <p className="mt-1">{assertion.statement}</p>
          {assertion.result !== "PASS" && assertion.reason ? (
            <p className="mt-1 text-mute">{assertion.reason}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Findings({ run }: { run: Run }) {
  if (run.findings.length === 0) return <Empty>The review reported no finding.</Empty>;
  return (
    <ul className="flex flex-col gap-3">
      {run.findings.map((finding) => (
        <li key={`${finding.attempt}-${finding.key}`} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={finding.blocking ? "warning" : "neutral"}>
              {finding.blocking ? "blocking" : finding.severity}
            </Badge>
            <span className="font-mono text-xs">{finding.key}</span>
            <span className="text-mute">
              {finding.source === "sayso" ? "Sayso · " : ""}attempt {finding.attempt} · {finding.category}
            </span>
          </div>
          <p className="mt-1">{finding.description}</p>
          <p className="mt-1 font-mono text-xs text-mute">{finding.evidence}</p>
        </li>
      ))}
    </ul>
  );
}

function Skills({ run }: { run: Run }) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap gap-2">
        {run.skills.map((skill) => (
          <Badge key={`${skill.source}-${skill.name}`} tone={skill.activated ? "success" : "neutral"}>
            {skill.name}
            {skill.version === null ? "" : ` v${skill.version}`} · {skill.source}
          </Badge>
        ))}
      </div>
      {run.skillProposals.map((proposal) => (
        <p key={`${proposal.source}-${proposal.name}`}>
          Skill proposal <span className="font-mono">{proposal.name}</span>: {proposal.state}
          {proposal.url ? (
            <>
              {" "}
              <a className="link" href={proposal.url} target="_blank" rel="noreferrer">
                review
              </a>
            </>
          ) : null}
          {proposal.reason ? <span className="text-mute"> {proposal.reason}</span> : null}
        </p>
      ))}
    </div>
  );
}
