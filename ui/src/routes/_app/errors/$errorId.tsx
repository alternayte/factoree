import { createFileRoute } from "@tanstack/react-router";
import { ErrorPage } from "@/features/errors/error-page";
import { wsSearch } from "@/lib/search";

/** docs/specs/error-watch.md. One production error with its investigations. */
export const Route = createFileRoute("/_app/errors/$errorId")({
  validateSearch: wsSearch,
  component: function ProductionError() {
    const { errorId } = Route.useParams();
    const { ws } = Route.useSearch();
    return <ErrorPage key={errorId} errorId={errorId} ws={ws} />;
  },
});
