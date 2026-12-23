import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { getRunTranscriptInfiniteOptions } from "@/api/@tanstack/react-query.gen";
import type { GetRunTranscriptResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, PageHeader, Section, SkeletonCard, Stack } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { formatBytes } from "@/features/retro/retro-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";
import { formatCallTime, formatClock } from "./run-format";

type Entry = GetRunTranscriptResponse["items"][number];

const kindLabel: Record<Entry["kind"], string> = {
  message: "agent",
  thinking: "thinking",
  input: "input",
  tool_call: "tool call",
  tool_result: "result",
  session: "session",
  output: "output",
};

/** The first lines a long text shows. A tool result shows fewer: it is often long and seldom read. */
const PREVIEW_LINES = 12;
const RESULT_PREVIEW_LINES = 4;
const PREVIEW_CHARS = 1200;

/** docs/specs/read-transcripts.md. One kept transcript as a timeline, a page of entries at a time. */
export function TranscriptPage({ runId, role, attempt, ws }: { runId: string; role: string; attempt: string; ws?: string }) {
  const me = useMe();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const transcript = useInfiniteQuery({
    ...getRunTranscriptInfiniteOptions({ path: { id: runId, role, attempt }, query: { linearWorkspaceId } }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(workspace),
    // A kept transcript does not change, and each page can be large.
    staleTime: Infinity,
  });
  const first = transcript.data?.pages[0];
  const entries = transcript.data?.pages.flatMap((page) => page.items) ?? [];
  const textUrl = `/admin/runs/${encodeURIComponent(runId)}/transcripts/${encodeURIComponent(role)}/${encodeURIComponent(attempt)}?${new URLSearchParams({ linearWorkspaceId, format: "text" }).toString()}`;
  return (
    <>
      <PageHeader
        crumb={
          <>
            <Link to="/runs" search={ws ? { ws } : {}} className="hover:text-body">
              runs
            </Link>{" "}
            /{" "}
            <Link to="/runs/$runId" params={{ runId }} search={ws ? { ws } : {}} className="hover:text-body">
              {runId.slice(0, 8)}
            </Link>{" "}
            / transcript
          </>
        }
        title={`${role} #${attempt}`}
        description="What one agent session wrote and did, after redaction. It is the output of an agent and no evidence."
        actions={
          first ? (
            <Button asChild>
              <a href={textUrl} download>
                Download text
              </a>
            </Button>
          ) : null
        }
      />
      {!workspace && !me.isPending ? <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert> : null}
      {transcript.isPending && workspace ? (
        <Stack>
          <SkeletonCard label="Loading the transcript" fields={4} />
        </Stack>
      ) : null}
      {first ? null : <ErrorAlert error={transcript.error} title="The transcript did not load" />}
      {first ? (
        <Stack>
          <Section title="Details">
            <KeyValue
              items={[
                { label: "Stored", prose: true, value: formatDate(first.createdAt) },
                { label: "Size", value: `${formatBytes(first.bytes)} compressed` },
                { label: "Entries", value: first.entryCount.toLocaleString() },
                { label: "Tool calls", value: first.toolCalls.toLocaleString() },
              ]}
            />
          </Section>
          {first.cut ? (
            <Alert tone="warning">This transcript is too large to read in full. The page and the download hold its start only.</Alert>
          ) : null}
          {first.timedToolCalls < first.toolCalls ? (
            <Alert tone="info">
              {first.timedToolCalls === 0
                ? "This transcript holds no time for its tool calls."
                : `This transcript holds no time for ${first.toolCalls - first.timedToolCalls} of its ${first.toolCalls} tool calls.`}
            </Alert>
          ) : null}
          <Section title={<PreviewTitle features={["read-transcripts"]}>Timeline</PreviewTitle>} description="The times are the ones that the agent CLI recorded, in your time zone.">
            {entries.length === 0 ? (
              <Empty>The session wrote nothing.</Empty>
            ) : (
              <ol className="flex flex-col divide-y divide-hairline">
                {entries.map((entry) => (
                  <TimelineEntry key={entry.index} entry={entry} />
                ))}
              </ol>
            )}
            {transcript.isFetchNextPageError ? <ErrorAlert error={transcript.error} title="The next entries did not load" className="mt-4" /> : null}
            {transcript.hasNextPage ? (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Button pending={transcript.isFetchingNextPage} onClick={() => void transcript.fetchNextPage()}>
                  Show more
                </Button>
                <span className="text-xs text-mute">
                  {entries.length.toLocaleString()} of {first.entryCount.toLocaleString()} entries
                </span>
              </div>
            ) : null}
          </Section>
        </Stack>
      ) : null}
    </>
  );
}

function TimelineEntry({ entry }: { entry: Entry }) {
  const tool = entry.kind === "tool_call" || entry.kind === "tool_result";
  return (
    <li className="grid grid-cols-1 gap-x-4 gap-y-1 py-2.5 text-sm first:pt-0 last:pb-0 sm:grid-cols-[104px_minmax(0,1fr)]">
      <div className="pt-0.5 font-mono text-xs tabular-nums text-mute">
        {entry.at !== null ? (
          <time dateTime={entry.at} title={new Date(entry.at).toLocaleString()}>
            {formatClock(entry.at)}
          </time>
        ) : tool ? (
          "not recorded"
        ) : (
          "—"
        )}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge tone={entry.failed ? "danger" : "neutral"}>
            {entry.failed && entry.kind === "tool_result" ? "failed" : kindLabel[entry.kind]}
          </Badge>
          {entry.tool !== null ? <span className="break-all font-mono text-xs text-ink">{entry.tool}</span> : null}
          {entry.durationMs !== null ? (
            // A call of a minute or more is what a reader of a long session looks for.
            <span className={`font-mono text-xs tabular-nums ${entry.durationMs >= 60_000 ? "text-warning" : "text-mute"}`}>ran {formatCallTime(entry.durationMs)}</span>
          ) : null}
          {entry.parentCallId !== null ? <span className="text-xs text-mute">subagent</span> : null}
        </div>
        <EntryText entry={entry} />
      </div>
    </li>
  );
}

/** The text of an entry. It is untrusted agent output, so it is only ever a text node. */
function EntryText({ entry }: { entry: Entry }) {
  const [open, setOpen] = useState(false);
  const text = entry.text.replace(/\s+$/, "");
  if (text === "") {
    return <p className="mt-1 text-mute">{entry.kind === "thinking" ? "The model provider hides this text." : "No text."}</p>;
  }
  const lines = text.split("\n");
  const previewLines = entry.kind === "tool_result" || entry.kind === "output" ? RESULT_PREVIEW_LINES : PREVIEW_LINES;
  const preview = lines.slice(0, previewLines).join("\n").slice(0, PREVIEW_CHARS);
  const long = preview.length < text.length;
  const prose = entry.kind === "message" || entry.kind === "thinking" || entry.kind === "input" || entry.kind === "session";
  return (
    <>
      <pre
        className={`mt-1 overflow-auto whitespace-pre-wrap break-words ${open ? "max-h-[70vh]" : ""} ${
          prose ? "font-sans text-sm text-body" : "rounded-control border border-hairline bg-canvas p-2 font-mono text-xs text-body"
        } ${entry.kind === "thinking" ? "text-mute" : ""}`}
      >
        {open || !long ? text : `${preview}…`}
      </pre>
      {long ? (
        <button type="button" className="link mt-1 text-xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open
            ? "Show less"
            : entry.cutFromChars !== null
              ? `Show more of ${entry.cutFromChars.toLocaleString()} characters`
              : `Show all (${lines.length.toLocaleString()} ${lines.length === 1 ? "line" : "lines"}, ${text.length.toLocaleString()} characters)`}
        </button>
      ) : null}
      {entry.cutFromChars !== null && (open || !long) ? (
        <p className="mt-1 text-xs text-mute">
          This page holds the first {entry.text.length.toLocaleString()} of {entry.cutFromChars.toLocaleString()} characters. Download the text to read the rest.
        </p>
      ) : null}
    </>
  );
}
