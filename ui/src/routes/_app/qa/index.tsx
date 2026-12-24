import { createFileRoute } from "@tanstack/react-router";
import { qaSearch } from "@/features/qa/qa-format";
import { QaPage } from "@/features/qa/qa-page";

/** docs/specs/qa-sweep.md. The QA sweeps of a workspace and what they found. */
export const Route = createFileRoute("/_app/qa/")({
  validateSearch: qaSearch,
  component: function Qa() {
    return <QaPage search={Route.useSearch()} />;
  },
});
