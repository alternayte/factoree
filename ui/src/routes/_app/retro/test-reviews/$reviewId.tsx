import { createFileRoute } from "@tanstack/react-router";
import { TestReviewPage } from "@/features/retro/test-review-page";
import { wsSearch } from "@/lib/search";

/** docs/specs/test-review.md. One test review with its measurement and its proposals. */
export const Route = createFileRoute("/_app/retro/test-reviews/$reviewId")({
  validateSearch: wsSearch,
  component: function TestReview() {
    const { reviewId } = Route.useParams();
    const { ws } = Route.useSearch();
    return <TestReviewPage reviewId={reviewId} ws={ws} />;
  },
});
