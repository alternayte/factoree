import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  getProductQueryKey,
  listRepositorySetupsOptions,
  listRepositorySetupsQueryKey,
} from "@/api/@tanstack/react-query.gen";
import {
  decideRepositoryMembership,
  listSetupDerivedHosts,
  startRepositorySetups,
  startTestReview,
  updateProduct,
} from "@/api/sdk.gen";
import type { ListRepositorySetupsResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Input } from "@/components/form";
import { Link, useNavigate } from "@tanstack/react-router";
import { Badge, Empty, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { formatDate } from "@/lib/utils";
import { DerivedHostsPanel, type CredentialPrefill, type DerivedHost } from "./derived-hosts";
import { PreviewTitle } from "@/components/preview-badge";

type Repository = ListRepositorySetupsResponse[number];
type Setup = NonNullable<Repository["setup"]>;

const ACTIVE: ReadonlyArray<Setup["status"]> = ["queued", "running"];

type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

// GitHub issue 216. An open setup pull request is work in progress, so it is blue, and only a
// configured repository is green.
const STATUS: Record<Setup["status"], { tone: Tone; label: string }> = {
  queued: { tone: "neutral", label: "queued" },
  running: { tone: "neutral", label: "running" },
  proposed: { tone: "accent", label: "pull request open" },
  partial: { tone: "warning", label: "partial pull request" },
  failed: { tone: "danger", label: "failed" },
  merged: { tone: "success", label: "merged" },
  unchanged: { tone: "success", label: "no change" },
  // DI-21.488. Closed without a merge, by a human or by a newer setup.
  closed: { tone: "neutral", label: "pull request closed" },
};

/** docs/specs/setup-speed-and-history.md. The badge of one setup; a skipped setup says so. */
export function setupStatus(setup: Pick<Setup, "status" | "skippedFromSetupId">): {
  tone: Tone;
  label: string;
} {
  if (setup.status === "unchanged" && setup.skippedFromSetupId !== null)
    return { tone: "success", label: "no change (skipped)" };
  return STATUS[setup.status];
}

/**
 * One line that says where a repository stands. docs/specs/setup-app-change-issues.md: a
 * registered repository takes issues, so it reads active whatever its latest setup says.
 */
function State({ repository }: { repository: Repository }) {
  // docs/specs/repository-membership.md. A claim no admin accepted takes no issue.
  if (repository.membership?.state === "pending") return <Badge tone="warning">waits for acceptance</Badge>;
  if (repository.membership?.state === "rejected") return <Badge tone="danger">rejected</Badge>;
  if (repository.needsSetupReason) return <Badge tone="danger">needs setup</Badge>;
  const setup = repository.setup;
  if (repository.registered) {
    const running = setup !== null && ACTIVE.includes(setup.status);
    const open =
      setup !== null && (setup.status === "proposed" || setup.status === "partial") && setup.pullRequestUrl !== null;
    return (
      <span className="flex flex-col items-start gap-1">
        <Badge tone="success">configured</Badge>
        {repository.membership?.decidedBy ? (
          <span className="text-xs text-mute">accepted by {repository.membership.decidedBy}</span>
        ) : null}
        {running ? <span className="text-xs text-mute">setup {setup.status}</span> : null}
        {open ? (
          <a className="text-xs" href={setup.pullRequestUrl!} target="_blank" rel="noreferrer">
            <Badge tone="accent">setup pull request open</Badge>
          </a>
        ) : null}
      </span>
    );
  }
  if (setup) {
    const status = setupStatus(setup);
    return <Badge tone={status.tone}>{status.label}</Badge>;
  }
  return <Badge tone="neutral">no config</Badge>;
}

/**
 * docs/specs/repository-setup-and-services.md. The repositories the GitHub App can read for this
 * product. A setup run writes and proves `.factoree/config.yaml` and opens a pull request. Nothing
 * starts a setup by itself.
 */
export function RepositorySetupSection({
  productId,
  linearWorkspaceId,
  allowedDomains,
  canEdit,
  onAddCredential,
}: {
  productId: string;
  linearWorkspaceId: string;
  allowedDomains: string[];
  canEdit: boolean;
  /** docs/specs/private-stack-onboarding.md. Opens the host credential form with the host filled in. */
  onAddCredential: (prefill: CredentialPrefill) => void;
}) {
  const client = useQueryClient();
  const options = listRepositorySetupsOptions({ path: { id: productId }, query: { linearWorkspaceId } });
  const repositories = useQuery({
    ...options,
    // A running setup changes its row, so the list refreshes while one runs.
    refetchInterval: (query) =>
      query.state.data?.some((repository) => repository.setup && ACTIVE.includes(repository.setup.status))
        ? 10_000
        : false,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  // docs/specs/private-stack-onboarding.md. The derived hosts a start waits on, before any setup runs.
  const [pending, setPending] = useState<{ repositories: string[]; hosts: DerivedHost[] } | null>(null);
  const refresh = () =>
    client.invalidateQueries({
      queryKey: listRepositorySetupsQueryKey({ path: { id: productId }, query: { linearWorkspaceId } }),
    });

  const start = useMutation({
    mutationFn: async (names: string[]) =>
      startRepositorySetups({
        path: { id: productId },
        body: { linearWorkspaceId, repositories: names },
        throwOnError: true,
      }),
    onSuccess: () => {
      setSelected([]);
      void refresh();
    },
  });

  // docs/specs/openspec.md. A setup that also proposes OpenSpec with the Factoree schema.
  const openSpecStart = useMutation({
    mutationFn: async (name: string) =>
      startRepositorySetups({
        path: { id: productId },
        body: { linearWorkspaceId, repositories: [name], openSpec: true },
        throwOnError: true,
      }),
    onSuccess: () => void refresh(),
  });

  // docs/specs/test-review.md. The product switch is only for the reviews that a retro starts.
  const navigate = useNavigate();
  const testReview = useMutation({
    mutationFn: async (repository: string) =>
      (await startTestReview({ path: { id: productId }, body: { linearWorkspaceId, repository }, throwOnError: true })).data,
    onSuccess: ({ reviewId }) =>
      void navigate({ to: "/retro/test-reviews/$reviewId", params: { reviewId }, search: { ws: linearWorkspaceId } }),
  });

  const preflight = useMutation({
    mutationFn: async (names: string[]) => {
      const hosts: DerivedHost[] = [];
      for (const repository of names) {
        const response = await listSetupDerivedHosts({
          path: { id: productId },
          query: { linearWorkspaceId, repository },
          throwOnError: true,
        });
        for (const entry of response.data.hosts) {
          if (!hosts.some((seen) => seen.host === entry.host && seen.repository === entry.repository)) hosts.push(entry);
        }
      }
      return { repositories: names, hosts };
    },
    onSuccess: (result) => {
      if (result.hosts.length === 0) start.mutate(result.repositories);
      else setPending(result);
    },
  });
  const requestStart = (names: string[]) => {
    setPending(null);
    preflight.mutate(names);
  };

  const allowHosts = useMutation({
    mutationFn: async (hosts: string[]) =>
      updateProduct({
        path: { id: productId },
        query: { linearWorkspaceId },
        body: { allowedDomains: [...new Set([...allowedDomains, ...hosts])] },
        throwOnError: true,
      }),
    onSuccess: async (_result, hosts) => {
      await client.invalidateQueries({
        queryKey: getProductQueryKey({ path: { id: productId }, query: { linearWorkspaceId } }),
      });
      setPending((current) =>
        current === null ? null : { ...current, hosts: current.hosts.filter((entry) => !hosts.includes(entry.host)) },
      );
    },
  });

  // The one manual step of a setup: a host outside the ecosystem host list goes on the product
  // allow list once, and the setup runs again.
  const allowHost = useMutation({
    mutationFn: async ({ host }: { host: string; repository: string }) =>
      updateProduct({
        path: { id: productId },
        query: { linearWorkspaceId },
        body: { allowedDomains: [...new Set([...allowedDomains, host])] },
        throwOnError: true,
      }),
    onSuccess: async (_result, { repository }) => {
      await client.invalidateQueries({
        queryKey: getProductQueryKey({ path: { id: productId }, query: { linearWorkspaceId } }),
      });
      start.mutate([repository]);
    },
  });

  // docs/specs/repository-membership.md. An admin accepts or rejects the claim of a repository.
  const decide = useMutation({
    mutationFn: async ({ repositoryId, decision }: { repositoryId: string; decision: "accept" | "reject" }) =>
      decideRepositoryMembership({
        path: { id: productId, repositoryId },
        body: { linearWorkspaceId, decision },
        throwOnError: true,
      }),
    onSuccess: () => void refresh(),
  });

  // A claim that waits for an admin comes first, so it is not lost below the fold.
  const waits = (repository: Repository) => (repository.membership?.state === "pending" ? 0 : 1);
  const all = [...(repositories.data ?? [])].sort((left, right) => waits(left) - waits(right));
  const needle = filter.trim().toLowerCase();
  const rows = needle === "" ? all : all.filter((repository) => repository.fullName.toLowerCase().includes(needle));
  const starting = (name: string) =>
    (start.isPending && (start.variables ?? []).includes(name)) ||
    (preflight.isPending && (preflight.variables ?? []).includes(name));
  const startable = (repository: Repository) =>
    canEdit && !(repository.setup && ACTIVE.includes(repository.setup.status));
  const toggle = (name: string) =>
    setSelected((current) => (current.includes(name) ? current.filter((entry) => entry !== name) : [...current, name]));

  return (
    <Section
      title={<PreviewTitle features={["repository-setup-and-services", "repository-membership", "setup-speed-and-history", "openspec"]}>Repositories</PreviewTitle>}
      description="The repositories the GitHub App can read. A setup run writes and proves the Factoree config, then opens a pull request with the parts that passed."
      flush={all.length > 0}
      actions={
        canEdit && selected.length > 0 ? (
          <Button onClick={() => requestStart(selected)} pending={preflight.isPending || start.isPending}>
            Set up {selected.length} selected
          </Button>
        ) : undefined
      }
    >
      {repositories.isPending ? <SkeletonRows label="Loading the repositories" /> : null}
      <ErrorAlert error={repositories.error} title="The repositories did not load" />
      <ErrorAlert error={start.error ?? openSpecStart.error} title="The setup did not start" />
      <ErrorAlert error={testReview.error} title="The test review did not start" />
      <ErrorAlert error={decide.error} title="The decision was not saved" />
      <ErrorAlert error={allowHost.error ?? allowHosts.error} title="The host was not added" />
      <ErrorAlert error={preflight.error} title="The hosts of the repository did not load" />
      {pending !== null ? (
        <div className="px-4">
          <DerivedHostsPanel
            hosts={pending.hosts}
            canEdit={canEdit}
            onAddAll={(hosts) => allowHosts.mutate(hosts)}
            addingAll={allowHosts.isPending}
            onAddCredential={onAddCredential}
            footer={
              <>
                <Button
                  onClick={() => {
                    start.mutate(pending.repositories);
                    setPending(null);
                  }}
                  disabled={allowHosts.isPending}
                >
                  Start setup of {pending.repositories.length === 1 ? pending.repositories[0] : `${String(pending.repositories.length)} repositories`}
                </Button>
                <Button variant="ghost" onClick={() => setPending(null)}>
                  Cancel
                </Button>
              </>
            }
          />
        </div>
      ) : null}
      {repositories.data && all.length === 0 ? (
        <Empty>The GitHub App can read no repository for this product.</Empty>
      ) : null}
      {all.length > 0 ? (
        <div className="border-b border-hairline px-4 py-3">
          <Input
            type="search"
            aria-label="Filter repositories"
            placeholder="Filter repositories"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      ) : null}
      {all.length > 0 && rows.length === 0 ? <Empty>No repository matches “{filter.trim()}”.</Empty> : null}
      {rows.length > 0 ? (
        <div className="max-h-96 overflow-auto">
          <table className="table">
            <thead className="sticky top-0 z-[1] bg-canvas">
              <tr>
                <th aria-label="Select" />
                <th>Repository</th>
                <th>State</th>
                <th>Last setup</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((repository) => (
                <RepositoryRow
                  key={repository.fullName}
                  repository={repository}
                  selected={selected.includes(repository.fullName)}
                  onToggle={() => toggle(repository.fullName)}
                  startable={startable(repository)}
                  onStart={() => requestStart([repository.fullName])}
                  onUseOpenSpec={() => openSpecStart.mutate(repository.fullName)}
                  startingOpenSpec={openSpecStart.isPending && openSpecStart.variables === repository.fullName}
                  onStartTestReview={() => testReview.mutate(repository.fullName)}
                  startingTestReview={testReview.isPending && testReview.variables === repository.fullName}
                  open={open === repository.fullName}
                  onOpen={() => setOpen(open === repository.fullName ? null : repository.fullName)}
                  onAllowHost={(host) => allowHost.mutate({ host, repository: repository.fullName })}
                  busy={start.isPending || preflight.isPending || allowHost.isPending || allowHosts.isPending || openSpecStart.isPending || testReview.isPending}
                  onAllowHosts={(hosts) => allowHosts.mutate(hosts)}
                  addingHosts={allowHosts.isPending}
                  onAddCredential={onAddCredential}
                  starting={starting(repository.fullName)}
                  addingHost={
                    allowHost.isPending && allowHost.variables?.repository === repository.fullName
                      ? allowHost.variables.host
                      : null
                  }
                  canEdit={canEdit}
                  productId={productId}
                  linearWorkspaceId={linearWorkspaceId}
                  onDecide={(decision) =>
                    repository.membership && decide.mutate({ repositoryId: repository.membership.repositoryId, decision })
                  }
                  deciding={
                    decide.isPending && decide.variables?.repositoryId === repository.membership?.repositoryId
                      ? decide.variables.decision
                      : null
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Section>
  );
}

function RepositoryRow(props: {
  repository: Repository;
  selected: boolean;
  onToggle: () => void;
  startable: boolean;
  onStart: () => void;
  /** docs/specs/openspec.md. Runs the setup again, and it proposes OpenSpec with the Factoree schema. */
  onUseOpenSpec: () => void;
  startingOpenSpec: boolean;
  /** docs/specs/test-review.md. Starts a test review of the repository and opens its page. */
  onStartTestReview: () => void;
  startingTestReview: boolean;
  open: boolean;
  onOpen: () => void;
  onAllowHost: (host: string) => void;
  onAllowHosts: (hosts: string[]) => void;
  addingHosts: boolean;
  onAddCredential: (prefill: CredentialPrefill) => void;
  busy: boolean;
  /** This row's setup start is in flight, so its button shows the spinner. */
  starting: boolean;
  /** The host this row is adding to the allow list, or null. */
  addingHost: string | null;
  canEdit: boolean;
  productId: string;
  linearWorkspaceId: string;
  onDecide: (decision: "accept" | "reject") => void;
  /** The decision in flight for this row, or null. */
  deciding: "accept" | "reject" | null;
}) {
  const { repository } = props;
  const membership = repository.membership;
  const undecided = membership !== null && membership.state !== "accepted";
  const setup = repository.setup;
  const again = repository.registered || setup !== null;
  return (
    <>
      <tr>
        <td>
          <input
            type="checkbox"
            aria-label={`Select ${repository.fullName}`}
            checked={props.selected}
            disabled={!props.startable}
            onChange={props.onToggle}
          />
        </td>
        <td className="t-value">
          <span className="block text-ink">{repository.fullName}</span>
          {repository.needsSetupReason ? <span className="block text-mute">{repository.needsSetupReason}</span> : null}
          {undecided ? (
            <span className="block text-xs text-mute">
              Claims this product at config {membership.configSha.slice(0, 7)}.{" "}
              {membership.requestedSecretNames.length === 0
                ? "Asks for no secret."
                : `Asks for ${membership.requestedSecretNames.join(", ")}.`}
              {membership.state === "rejected" && membership.decidedBy ? ` Rejected by ${membership.decidedBy}.` : ""}
            </span>
          ) : null}
          {/* docs/specs/sandbox-provider-spillover.md. Runs go to another provider while one is left. */}
          {repository.buildAheadFailures.map((failure) => (
            <span key={failure.provider} className="block text-xs text-danger">
              Build-ahead failed on {failure.provider}: {failure.reason}
            </span>
          ))}
        </td>
        <td>
          <State repository={repository} />
        </td>
        <td className="whitespace-nowrap text-body">
          {setup ? (
            <>
              <span className="block">{formatDate(setup.createdAt)}</span>
              {setup.pullRequestUrl && setup.status !== "closed" ? (
                <a className="link" href={setup.pullRequestUrl} target="_blank" rel="noreferrer">
                  Pull request
                </a>
              ) : null}
            </>
          ) : (
            <span className="text-mute">never</span>
          )}
        </td>
        <td className="min-w-64 text-right">
          {undecided && props.canEdit ? (
            <>
              <Button
                variant="primary"
                className="mr-2"
                onClick={() => props.onDecide("accept")}
                disabled={props.deciding !== null && props.deciding !== "accept"}
                pending={props.deciding === "accept"}
              >
                Accept
              </Button>
              {membership.state === "pending" ? (
                <Button
                  variant="ghost"
                  className="mr-2"
                  onClick={() => props.onDecide("reject")}
                  disabled={props.deciding !== null && props.deciding !== "reject"}
                  pending={props.deciding === "reject"}
                >
                  Reject
                </Button>
              ) : null}
            </>
          ) : null}
          {setup ? (
            <Link
              className="link mr-2"
              to="/products/$productId/setups"
              params={{ productId: props.productId }}
              search={{ ws: props.linearWorkspaceId, repository: repository.fullName }}
            >
              History
            </Link>
          ) : null}
          {membership !== null && !undecided ? (
            <Link
              className="link mr-2"
              to="/products/$productId/proofs"
              params={{ productId: props.productId }}
              search={{ ws: props.linearWorkspaceId, repository: membership.repositoryId }}
            >
              PR proofs
            </Link>
          ) : null}
          {setup?.report || setup?.failureMessage ? (
            <Button variant="ghost" onClick={props.onOpen}>
              {props.open ? "Hide report" : "Report"}
            </Button>
          ) : null}
          {props.canEdit && repository.registered && !undecided ? (
            <Button
              variant="ghost"
              className="mr-2"
              title="Measures the tests of the repository in a sandbox and checks proposals that make them faster. It takes up to 4 hours and costs one or two agent sessions."
              onClick={props.onStartTestReview}
              disabled={props.busy && !props.startingTestReview}
              pending={props.startingTestReview}
            >
              Start test review
            </Button>
          ) : null}
          {props.startable && again ? (
            <Button
              variant="ghost"
              className="mr-2"
              title="Runs the setup again. Its pull request adds OpenSpec with the Factoree schema, and each run then writes its spec change."
              onClick={props.onUseOpenSpec}
              disabled={props.busy && !props.startingOpenSpec}
              pending={props.startingOpenSpec}
            >
              Use OpenSpec
            </Button>
          ) : null}
          {props.startable ? (
            <Button
              variant="secondary"
              onClick={props.onStart}
              disabled={props.busy && !props.starting}
              pending={props.starting}
            >
              {again ? "Run setup again" : "Set up"}
            </Button>
          ) : null}
        </td>
      </tr>
      {props.open && setup ? (
        <tr>
          <td colSpan={5}>
            {setup.failureMessage ? <p className="text-body">{setup.failureMessage}</p> : null}
            {setup.deniedHosts.length > 0 && props.canEdit ? (
              <div className="my-2 flex flex-wrap gap-2">
                {setup.deniedHosts.map((host) => (
                  <Button
                    key={host}
                    variant="secondary"
                    onClick={() => props.onAllowHost(host)}
                    disabled={props.busy && props.addingHost !== host}
                    pending={props.addingHost === host}
                  >
                    Add {host} to product allow list
                  </Button>
                ))}
              </div>
            ) : null}
            {setup.derivedHosts.length > 0 ? (
              <DerivedHostsPanel
                hosts={setup.derivedHosts}
                canEdit={props.canEdit}
                onAddAll={props.onAllowHosts}
                addingAll={props.addingHosts}
                onAddCredential={props.onAddCredential}
              />
            ) : null}
            {setup.report ? (
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-body">{setup.report}</pre>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
