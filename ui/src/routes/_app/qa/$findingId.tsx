import { createFileRoute } from "@tanstack/react-router";
import { FindingPage } from "@/features/qa/finding-page";
import { wsSearch } from "@/lib/search";

/** docs/specs/qa-sweep.md. One finding of a QA sweep with its evidence. */
export const Route = createFileRoute("/_app/qa/$findingId")({
  validateSearch: wsSearch,
  component: function QaFinding() {
    const { findingId } = Route.useParams();
    const { ws } = Route.useSearch();
    return <FindingPage key={findingId} findingId={findingId} ws={ws} />;
  },
});
