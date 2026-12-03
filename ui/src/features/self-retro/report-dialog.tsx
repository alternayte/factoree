import { useMutation, useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { getSelfFindingReportOptions } from "@/api/@tanstack/react-query.gen";
import { openSelfFindingReport } from "@/api/sdk.gen";
import type { GetSelfRetroResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { CopyButton } from "@/components/copy";
import { Field, Input, Textarea } from "@/components/form";
import { Alert, ErrorAlert, SkeletonRows } from "@/components/layout";

type Finding = GetSelfRetroResponse["findings"][number];

const REMOVED = "[removed]";

/** The text with each `[removed]` highlighted, so the admin sees what the scrub took out. */
function Highlighted({ text }: { text: string }) {
  const parts = text.split(REMOVED);
  const out: ReactNode[] = [];
  parts.forEach((part, index) => {
    out.push(<span key={`t${index}`}>{part}</span>);
    if (index < parts.length - 1) {
      out.push(
        <mark key={`m${index}`} className="rounded-sm bg-warning-soft px-0.5 text-ink">
          {REMOVED}
        </mark>,
      );
    }
  });
  return <>{out}</>;
}

/**
 * docs/specs/self-retro.md. "Report to Factoree": the rendered title and body, each `[removed]`
 * highlighted, both editable. Only "Open on GitHub" leaves the install, as a URL in the admin's
 * own browser. Factoree calls no GitHub API.
 */
export function ReportDialog({ finding, onClose, onReported }: { finding: Finding; onClose: () => void; onReported: (finding: Finding) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const report = useQuery({ ...getSelfFindingReportOptions({ path: { id: finding.id } }), staleTime: Infinity, gcTime: 0 });
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [cut, setCut] = useState(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  useEffect(() => {
    if (report.data && title === null) {
      setTitle(report.data.title);
      setBody(report.data.body);
    }
  }, [report.data, title]);

  const open = useMutation({
    mutationFn: async (tab: Window | null) => {
      const answer = (await openSelfFindingReport({ path: { id: finding.id }, body: { title: title ?? "", body: body ?? "" }, throwOnError: true })).data;
      if (tab !== null) tab.location.href = answer.url;
      else window.open(answer.url, "_blank", "noopener,noreferrer");
      return answer;
    },
    onSuccess: (answer) => {
      setCut(answer.cut);
      onReported(answer.finding);
    },
    onError: (_error, tab) => tab?.close(),
  });

  const removed = `${title ?? ""}\n${body ?? ""}`.split(REMOVED).length - 1;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="dialog m-auto w-[min(48rem,calc(100vw-2rem))] rounded-card border border-hairline-strong bg-panel p-0 text-body"
    >
      <div className="flex max-h-[80vh] flex-col gap-4 overflow-y-auto p-4">
        <h2 id={titleId} className="t-section">
          Report to Factoree
        </h2>
        <p className="text-sm">
          Factoree built this report from the typed fields of the finding, and removed every name, id, URL and copied sentence the install knows. Read it, and edit it. Only "Open on GitHub" leaves the install: it opens the issue form on{" "}
          <span className="font-mono">{report.data?.upstreamRepository ?? "the upstream repository"}</span> in a new tab, under your own GitHub account.
        </p>
        {report.isPending ? <SkeletonRows rows={4} label="Rendering the report" /> : null}
        <ErrorAlert error={report.error} title="The report did not render" />
        {report.data && title !== null && body !== null ? (
          <>
            <Field label="Title">{(props) => <Input {...props} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
            <Field label="Body" hint={`${removed} ${removed === 1 ? "removal" : "removals"} highlighted below.`}>
              {(props) => <Textarea {...props} mono rows={12} value={body} onChange={(e) => setBody(e.target.value)} />}
            </Field>
            <div className="flex flex-col gap-1">
              <span className="t-label text-mute">What leaves the install</span>
              <pre className="max-h-64 overflow-auto rounded-md border border-hairline bg-canvas p-3 font-mono text-xs break-words whitespace-pre-wrap">
                <Highlighted text={`${title}\n\n${body}`} />
              </pre>
            </div>
            <a className="link inline-flex items-center gap-1 text-sm" href={report.data.searchUrl} target="_blank" rel="noreferrer">
              Search existing reports for {finding.fingerprint} <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
            {cut ? (
              <Alert tone="warning" title="The body is too long for the URL">
                The form opened with the title only. Copy the body, and paste it into the form.
                <div className="mt-2">
                  <CopyButton value={body} label="Copy body" />
                </div>
              </Alert>
            ) : null}
            <ErrorAlert error={open.error} title="The report did not open" />
          </>
        ) : null}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-hairline px-4 py-3">
        <Button variant="ghost" onClick={onClose}>
          {open.isSuccess ? "Close" : "Cancel"}
        </Button>
        <Button
          variant="primary"
          mutation={open}
          disabled={!report.data || title === null || title.trim() === ""}
          onClick={() => {
            // The tab opens on the click, so the browser does not block it as a pop-up.
            const tab = window.open("about:blank", "_blank");
            if (tab !== null) tab.opener = null;
            open.mutate(tab);
          }}
        >
          Open on GitHub
        </Button>
      </div>
    </dialog>
  );
}
