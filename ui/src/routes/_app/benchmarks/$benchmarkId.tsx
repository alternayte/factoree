import { createFileRoute } from "@tanstack/react-router";
import { BenchmarkPage } from "@/features/benchmark/benchmark-page";
import { wsSearch } from "@/lib/search";

/** docs/specs/benchmark.md. One benchmark with its matrix. */
export const Route = createFileRoute("/_app/benchmarks/$benchmarkId")({
  validateSearch: wsSearch,
  component: function Benchmark() {
    const { benchmarkId } = Route.useParams();
    const { ws } = Route.useSearch();
    return <BenchmarkPage key={benchmarkId} benchmarkId={benchmarkId} ws={ws} />;
  },
});
