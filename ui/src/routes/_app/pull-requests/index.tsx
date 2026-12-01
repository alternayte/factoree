import { createFileRoute } from "@tanstack/react-router";
import { PullRequestsPage, pullRequestsSearch } from "@/features/pull-requests/pull-requests-page";

export const Route = createFileRoute("/_app/pull-requests/")({
  validateSearch: pullRequestsSearch,
  component: function PullRequests() {
    const search = Route.useSearch();
    return <PullRequestsPage search={search} />;
  },
});
