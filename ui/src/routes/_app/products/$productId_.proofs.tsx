import { createFileRoute } from "@tanstack/react-router";
import { PrProofsPage } from "@/features/products/pr-proofs-page";

/** docs/specs/pr-proof.md. The PR proofs of one repository of a product. `repository` is its id. */
export type PrProofsSearch = { ws?: string; repository: string };

export const Route = createFileRoute("/_app/products/$productId_/proofs")({
  validateSearch: (search: Record<string, unknown>): PrProofsSearch => ({
    ...(typeof search.ws === "string" && search.ws ? { ws: search.ws } : {}),
    repository: typeof search.repository === "string" ? search.repository : "",
  }),
  component: function PrProofs() {
    const { productId } = Route.useParams();
    const { ws, repository } = Route.useSearch();
    return <PrProofsPage productId={productId} ws={ws} repositoryId={repository} />;
  },
});
