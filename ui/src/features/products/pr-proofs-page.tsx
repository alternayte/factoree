import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { listPrProofs, updatePrProofSettings } from "@/api/sdk.gen";
import type { ListPrProofsResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Field, SavedNote, Select, Switch } from "@/components/form";
import { Alert, Badge, Empty, ErrorAlert, PageHeader, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";
import { formatCost, formatDuration } from "@/features/runs/run-format";
import { useMe } from "@/lib/session";
import { formatDate } from "@/lib/utils";
import { pickWorkspace } from "@/lib/workspace";

type Proof = ListPrProofsResponse["proofs"][number];
type Repository = ListPrProofsResponse["repository"];
type Settings = Pick<Repository, "mode" | "failsCheck">;

const MODES: Array<{ value: Settings["mode"]; label: string; hint: string }> = [
  { value: "off", label: "Off", hint: "Factoree proves only its own pull requests." },
  { value: "asked", label: "When asked", hint: "A user with write access comments with a mention of the Factoree app and the word check." },
  { value: "automatic", label: "Automatic", hint: "Each ready pull request with a linked issue, two minutes after the last push. A comment also works." },
];

/** The color follows the GitHub check. A proof with no result is grey, never red. */
function outcome(proof: Proof): { tone: "success" | "danger" | "accent" | "neutral"; label: string } {
  if (proof.status === "waiting") return { tone: "accent", label: "waits for a sandbox" };
  if (proof.status === "running") return { tone: "accent", label: "running" };
  if (proof.status === "cancelled") return { tone: "neutral", label: "stopped" };
  if (proof.conclusion === "success") return { tone: "success", label: "proven" };
  if (proof.conclusion === "failure") return { tone: "danger", label: "failed" };
  return { tone: "neutral", label: "neutral" };
}

function durationOf(proof: Proof): number | null {
  return proof.endedAt === null ? null : new Date(proof.endedAt).getTime() - new Date(proof.createdAt).getTime();
}

/** docs/specs/pr-proof.md. When Factoree proves the other pull requests of a repository, and each proof. */
export function PrProofsPage({ productId, ws, repositoryId }: { productId: string; ws?: string; repositoryId: string }) {
  const me = useMe();
  const client = useQueryClient();
  const workspace = pickWorkspace(me.data?.memberships ?? [], ws);
  const linearWorkspaceId = workspace?.linearWorkspaceId ?? "";
  const queryKey = ["pr-proofs", linearWorkspaceId, productId, repositoryId];
  const proofs = useInfiniteQuery({
    queryKey,
    enabled: Boolean(workspace) && repositoryId !== "",
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      (
        await listPrProofs({
          path: { id: productId, repositoryId },
          query: { linearWorkspaceId, ...(pageParam === null ? {} : { cursor: pageParam }) },
          throwOnError: true,
        })
      ).data,
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: (query) =>
      query.state.data?.pages[0]?.proofs.some((proof) => proof.status === "waiting" || proof.status === "running") ? 15_000 : false,
  });
  const save = useMutation({
    mutationFn: async (settings: Settings) =>
      updatePrProofSettings({ path: { id: productId, repositoryId }, body: { linearWorkspaceId, ...settings }, throwOnError: true }),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  const repository = proofs.data?.pages[0]?.repository;
  const entries = proofs.data?.pages.flatMap((page) => page.proofs) ?? [];
  // A save in flight shows its own values, so a control does not jump back.
  const shown: Settings | undefined = save.isPending ? save.variables : repository;
  const disabled = workspace?.admin !== true || save.isPending;

  return (
    <div>
      <PageHeader
        crumb={
          <Link to="/products/$productId" params={{ productId }} search={ws ? { ws } : {}} className="hover:text-body">
            product
          </Link>
        }
        title={repository?.fullName ?? "PR proofs"}
        description="Factoree proves that a pull request does what its linked issue asks, whoever wrote it."
      />
      {me.data && !workspace ? <Alert tone="info">You are a member of no workspace where Factoree is installed.</Alert> : null}
      <ErrorAlert error={proofs.error} title="The PR proofs did not load" />
      {repository && !repository.ready ? (
        <Alert tone="warning">This repository has no merged Factoree setup, so Factoree starts no proof here.</Alert>
      ) : null}
      {shown ? (
        <Section title={<PreviewTitle features={["pr-proof"]}>PR proofs</PreviewTitle>} actions={<SavedNote show={save.isSuccess} />}>
          <div className="grid max-w-xl gap-4">
            <Field label="Prove other pull requests" hint={MODES.find((mode) => mode.value === shown.mode)?.hint}>
              {(props) => (
                <Select
                  {...props}
                  disabled={disabled}
                  value={shown.mode}
                  onChange={(event) => save.mutate({ mode: event.target.value as Settings["mode"], failsCheck: shown.failsCheck })}
                >
                  {MODES.map((mode) => (
                    <option key={mode.value} value={mode.value}>
                      {mode.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Switch
              label="Fail the check when a requirement fails"
              checked={shown.failsCheck}
              disabled={disabled || shown.mode === "off"}
              onCheckedChange={(failsCheck) => save.mutate({ mode: shown.mode, failsCheck })}
            />
            <ErrorAlert error={save.error} title="The settings were not saved" />
          </div>
        </Section>
      ) : null}
      <Section title="Proofs" flush={entries.length > 0}>
        {proofs.isPending && workspace ? <SkeletonRows label="Loading the PR proofs" /> : null}
        {proofs.data && entries.length === 0 ? <Empty>Factoree proved no pull request of this repository yet.</Empty> : null}
        {entries.length > 0 ? (
          <div className="overflow-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Pull request</th>
                  <th>Issue</th>
                  <th>Result</th>
                  <th className="text-right">Time</th>
                  <th className="text-right">Cost</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((proof) => {
                  const { tone, label } = outcome(proof);
                  return (
                    <tr key={proof.id}>
                      <td className="whitespace-nowrap text-body">
                        {formatDate(proof.createdAt)}
                        {proof.askedBy ? <span className="block text-xs text-mute">asked by {proof.askedBy}</span> : null}
                      </td>
                      <td>
                        <a className="link" href={proof.url} target="_blank" rel="noreferrer">
                          #{proof.number} {proof.title}
                        </a>
                        <span className="block font-mono text-xs text-mute">{proof.headSha.slice(0, 7)}</span>
                      </td>
                      <td className="whitespace-nowrap">
                        {proof.issue ? (
                          <a className="link" href={proof.issue.url} target="_blank" rel="noreferrer">
                            {proof.issue.reference}
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        <Badge tone={tone}>{label}</Badge>
                        {proof.result ? <span className="mt-1 block text-xs text-mute">{proof.result}</span> : null}
                      </td>
                      <td className="t-value whitespace-nowrap text-right">{formatDuration(durationOf(proof))}</td>
                      <td className="t-value text-right">{formatCost(proof.costUsd)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        {proofs.hasNextPage ? (
          <div className="p-3">
            <Button variant="ghost" onClick={() => void proofs.fetchNextPage()} pending={proofs.isFetchingNextPage}>
              Show more
            </Button>
          </div>
        ) : null}
      </Section>
    </div>
  );
}
