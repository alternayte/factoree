import { createFileRoute } from "@tanstack/react-router";
import { TranscriptPage } from "@/features/runs/transcript-page";
import { wsSearch } from "@/lib/search";

/** docs/specs/read-transcripts.md. One kept transcript of a run. */
export const Route = createFileRoute("/_app/runs/$runId_/transcripts/$role/$attempt")({
  validateSearch: wsSearch,
  component: function Transcript() {
    const { runId, role, attempt } = Route.useParams();
    const { ws } = Route.useSearch();
    return <TranscriptPage runId={runId} role={role} attempt={attempt} ws={ws} />;
  },
});
