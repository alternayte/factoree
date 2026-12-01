import { createFileRoute } from "@tanstack/react-router";
import { ResultsPage, resultsSearch } from "@/features/results/results-page";

export const Route = createFileRoute("/_app/results/")({
  validateSearch: resultsSearch,
  component: function Results() {
    const search = Route.useSearch();
    return <ResultsPage search={search} />;
  },
});
