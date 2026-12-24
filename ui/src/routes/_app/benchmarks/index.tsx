import { createFileRoute } from "@tanstack/react-router";
import { benchmarkSearch } from "@/features/benchmark/benchmark-format";
import { BenchmarksPage } from "@/features/benchmark/benchmarks-page";

/** docs/specs/benchmark.md. The benchmarks of a workspace, and the start of a new one. */
export const Route = createFileRoute("/_app/benchmarks/")({
  validateSearch: benchmarkSearch,
  component: function Benchmarks() {
    return <BenchmarksPage search={Route.useSearch()} />;
  },
});
