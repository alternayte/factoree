import { createFileRoute } from "@tanstack/react-router";
import { ErrorsPage } from "@/features/errors/errors-page";
import { errorsSearch } from "@/features/errors/error-format";

/** docs/specs/error-watch.md. The production errors of a workspace. */
export const Route = createFileRoute("/_app/errors/")({
  validateSearch: errorsSearch,
  component: function Errors() {
    return <ErrorsPage search={Route.useSearch()} />;
  },
});
