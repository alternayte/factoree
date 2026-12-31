import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { readQaFindingOptions, readQaFindingQueryKey } from "@/api/@tanstack/react-query.gen";
import { createQaFindingIssue, dismissQaFinding } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import { Field, Select } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, PageHeader, Section, SkeletonCard, Stack } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { DISMISS, KIND, resultOf, STATE, VERDICT, type FindingDetail } from "./qa-format";

const POLL_MS = 10_000;
const RUN: Record<FindingDetail["replays"][number]["result"], string> = {
  failed: "failed as the finding says",
  passed: "passed",
  other: "failed for another reason",
  unstable: "failed and then passed",
  blocked: "did not run",
};
const SOURCE: Record<NonNullable<FindingDetail["source"]>["kind"], string> = { goal: "The product goal", doc: "The doc", issue: "The issue" };

/** docs/specs/qa-sweep.md. One finding: what the explorer saw, what Factoree repeated, and what a person decides. */
export function FindingPage({ findingId, ws }: { findingId: string; ws?: string }) {
  const me = useMe();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const finding = useQuery({
    ...readQaFindingOptions({ path: { id: findingId }, query: { linearWorkspaceId } }),
    enabled: Boolean(workspace),
    refetchInterval: (q) => (q.state.data?.state === "open" ? POLL_MS : false),
  });
  const crumb = (
    <Link to="/qa" search={ws ? { ws } : {}} className="hover:text-body">
      qa
    </Link>
  );
  if (!workspace) {
    return (
      <>
        <PageHeader crumb={crumb} title="Finding" />
        <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert>
      </>
    );
  }
  if (finding.isPending) {
    return (
      <Stack>
        <SkeletonCard label="Loading the finding" fields={6} />
        <SkeletonCard fields={3} />
      </Stack>
    );
  }
  if (finding.isError) {
    return (
      <>
        <PageHeader crumb={crumb} title="Finding" />
        <ErrorAlert error={finding.error} title="The finding did not load" />
      </>
    );
  }
  const data = finding.data;
  const result = resultOf(data.result);
  return (
    <>
      <PageHeader
        crumb={
          <>
            {crumb} / {data.id.slice(0, 8)}
          </>
        }
        title={<PreviewTitle features={["qa-sweep", "qa-finding-recheck", "clear-visual-evidence"]}>{data.title}</PreviewTitle>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={STATE[data.state].tone}>{STATE[data.state].label}</Badge>
            <Badge tone={result.tone}>{result.label}</Badge>
            <span>{data.productName}</span>
          </span>
        }
      />
      <Stack>
        <Section title="Verdict">
          <p className="max-w-[75ch] text-base font-medium break-words text-ink">{data.words.verdict}</p>
          <dl className="mt-4 grid max-w-[75ch] gap-3 text-sm">
            {data.kind === "look" ? <Outcome label="What the explorer saw">{data.description}</Outcome> : null}
            {data.words.expected ? <Outcome label="Expected">{data.words.expected}</Outcome> : null}
            {data.words.actual ? <Outcome label="Actual">{data.words.actual}</Outcome> : null}
            {data.words.steps.length > 0 ? (
              <Outcome label="Steps to reproduce">
                <ol className="list-decimal space-y-1 pl-5">
                  {data.words.steps.map((step, index) => (
                    <li key={index}>{step}</li>
                  ))}
                </ol>
              </Outcome>
            ) : null}
          </dl>
        </Section>
        {data.state === "fixed" && data.recheckNote ? (
          <Section title="Fixed">
            <p className="max-w-[75ch] text-sm break-words text-ink">{data.recheckNote}</p>
          </Section>
        ) : null}
        <Decision finding={data} linearWorkspaceId={linearWorkspaceId} canEdit={workspace.admin} />
        {data.hasVideo ? (
          <Section title="Video" description="The first run that failed. The labels name the steps.">
            <video controls muted playsInline preload="metadata" src={fileOf(data.id, "video", linearWorkspaceId)} aria-label={`The steps of the finding: ${data.title}`} className="aspect-video w-full max-w-4xl rounded-control border border-hairline bg-canvas" />
          </Section>
        ) : null}
        {data.hasImage ? (
          <Section title="Screenshot">
            <img src={fileOf(data.id, "image", linearWorkspaceId)} alt={`The page of the finding: ${data.title}`} className="max-h-[36rem] max-w-full rounded-control border border-hairline" />
          </Section>
        ) : null}
        <Section title="Details">
          {data.kind === "look" ? null : <p className="mb-4 max-w-[75ch] text-sm break-words whitespace-pre-wrap text-ink">{data.description}</p>}
          <KeyValue
            items={[
              { label: "Kind", prose: true, value: `${KIND[data.kind].label}. ${KIND[data.kind].hint}` },
              { label: "Repository", value: `${data.repositoryFullName}@${data.sha.slice(0, 7)}` },
              ...(data.areaName ? [{ label: "Area", prose: true, value: data.areaName }] : []),
              ...(data.route ? [{ label: "Page", value: data.route }] : []),
              { label: "Seen", prose: true, value: `${data.seen} ${data.seen === 1 ? "time" : "times"}, last ${formatDate(data.lastSeenAt)}` },
              ...(data.source ? [{ label: "Source", prose: true, value: `${SOURCE[data.source.kind]}${data.source.kind === "goal" ? "" : ` ${data.source.name}`}: “${data.source.quote}”` }] : []),
              ...(data.issue
                ? [
                    {
                      label: "Issue",
                      prose: true,
                      value: (
                        <>
                          <a href={data.issue.url} target="_blank" rel="noreferrer" className="link t-value">
                            {data.issue.identifier}
                          </a>{" "}
                          created by {data.issueCreatedBy ?? "Factoree"}
                          {data.delegated ? " and delegated to Factoree" : ", and not delegated"}
                        </>
                      ),
                    },
                  ]
                : []),
              ...(data.dismissReason ? [{ label: "Dismissed", prose: true, value: `${DISMISS[data.dismissReason]}, by ${data.dismissedBy ?? "a person"}, ${formatDate(data.stateAt)}` }] : []),
            ]}
          />
        </Section>
        {data.entry ? (
          <Section title="Runs" description="Factoree runs the reproduction itself, each time in a new sandbox at the same commit.">
            {data.replays.length === 0 ? <Empty>No run ended yet.</Empty> : null}
            <ol className="flex flex-col gap-1.5">
              {data.replays.map((run, index) => (
                <li key={index} className="text-sm text-body">
                  Run {index + 1} {RUN[run.result]}.<span className="t-hint line-clamp-4 break-words">{run.reason}</span>
                </li>
              ))}
            </ol>
            <details className="mt-3">
              <summary className="link cursor-pointer text-sm">Show the check</summary>
              <div className="mt-2">
                <Pre>{JSON.stringify(data.entry, null, 2)}</Pre>
              </div>
            </details>
          </Section>
        ) : null}
        {data.verdict ? (
          <Section title="Refuter" description={`A fresh agent reads the code and tries to disprove the finding.${data.verdictSha ? ` It read the commit ${data.verdictSha.slice(0, 7)}.` : ""}`}>
            <div className="flex min-w-0 flex-col gap-3">
              <span>
                <Badge tone={VERDICT[data.verdict].tone}>{VERDICT[data.verdict].label}</Badge>
              </span>
              <p className="max-w-[75ch] text-sm break-words whitespace-pre-wrap text-ink">{data.verdictReason}</p>
              {data.citations.length > 0 ? (
                <div className="min-w-0">
                  <p className="t-label mb-1.5">Cited lines, checked by Factoree</p>
                  <Pre>{data.citations.map((citation) => `${citation.file}:${citation.line}  ${citation.text}`).join("\n")}</Pre>
                </div>
              ) : null}
            </div>
          </Section>
        ) : null}
      </Stack>
    </>
  );
}

const fileOf = (findingId: string, file: "image" | "video", linearWorkspaceId: string): string =>
  `/admin/qa/findings/${encodeURIComponent(findingId)}/${file}?linearWorkspaceId=${encodeURIComponent(linearWorkspaceId)}`;

const Outcome = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="t-label mb-0.5">{label}</dt>
    <dd className="break-words text-ink">{children}</dd>
  </div>
);

const Pre = ({ children }: { children: ReactNode }) => (
  <pre className="max-h-96 overflow-auto rounded-control border border-hairline bg-canvas p-3 font-mono text-xs break-words whitespace-pre-wrap text-body">{children}</pre>
);

type DismissReason = NonNullable<FindingDetail["dismissReason"]>;

const isAutomatic = (finding: FindingDetail): boolean => finding.kind === "fault" && finding.result === "proven" && finding.verdict === "real";

/** What an open finding waits for. */
function waitsFor(finding: FindingDetail): string {
  if (finding.result === null) return "Factoree still repeats this finding.";
  if (finding.recheck) return "Factoree creates the issue when the default branch still has this defect.";
  if (isAutomatic(finding)) return "Factoree creates the issue itself, at the latest on the next day that the daily issue cap allows it.";
  return finding.delegated ? "Create the issue, and Factoree starts the fix. Or dismiss the finding." : "Create the issue, and a person fixes it, because no check proves this finding. Or dismiss the finding.";
}

function Decision({ finding, linearWorkspaceId, canEdit }: { finding: FindingDetail; linearWorkspaceId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState<DismissReason>("not_a_bug");
  const path = { id: finding.id };
  const onSuccess = (data: FindingDetail) => {
    setDismissing(false);
    qc.setQueryData(readQaFindingQueryKey({ path, query: { linearWorkspaceId } }), data);
    void qc.invalidateQueries({ predicate: (query) => ["listQaFindings", "listQaSweeps"].includes((query.queryKey[0] as { _id?: string } | undefined)?._id ?? "") });
  };
  const create = useMutation({ mutationFn: async () => (await createQaFindingIssue({ path, body: { linearWorkspaceId }, throwOnError: true })).data, onSuccess });
  const dismiss = useMutation({ mutationFn: async () => (await dismissQaFinding({ path, body: { linearWorkspaceId, reason }, throwOnError: true })).data, onSuccess });

  if (finding.state !== "open") return null;
  return (
    <Section title="Decide" description={waitsFor(finding)}>
      {finding.issueProblem ? <p className="mb-3 max-w-[75ch] text-sm break-words text-ink">Factoree could not create the issue{isAutomatic(finding) ? ", and tries again each day" : ""}. {finding.issueProblem}</p> : null}
      {finding.recheckNote ? <p className="mb-3 max-w-[75ch] text-sm break-words text-ink">{finding.recheckNote}</p> : null}
      {finding.recheck ? (
        <p role="status" className="text-sm text-ink">
          Checking on {finding.recheck.branch}. {finding.recheck.runs} of 3 runs ended.
        </p>
      ) : finding.result === null ? null : canEdit ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? "Starting…" : "Create issue"}
          </Button>
          <Button variant="secondary" disabled={create.isPending} onClick={() => setDismissing(true)}>
            Dismiss
          </Button>
        </div>
      ) : (
        <p className="t-hint">A workspace admin decides.</p>
      )}
      <ErrorAlert error={create.error} className="mt-3" />
      <Confirm open={dismissing} title="Dismiss this finding?" confirmLabel="Dismiss" mutation={dismiss} onCancel={() => setDismissing(false)} onConfirm={() => dismiss.mutate()}>
        <p>A later sweep does not show this defect again.</p>
        <Field label="Reason" className="mt-3">
          {(props) => (
            <Select {...props} value={reason} onChange={(event) => setReason(event.target.value as DismissReason)}>
              {(Object.keys(DISMISS) as DismissReason[]).map((key) => (
                <option key={key} value={key}>
                  {DISMISS[key]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </Confirm>
    </Section>
  );
}
