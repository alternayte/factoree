import type { HostCredentialAccess } from "~/domain/products/host-credentials.js";
import type { WarmSnapshotStore } from "~/domain/runs/warm-snapshot.js";
import type { BenchmarkConfiguration } from "./benchmark.js";

/**
 * docs/specs/benchmark.md. What a trial changes about its sandboxes: the runner of the implementer, the
 * snapshots, and the hosts that an agent reaches.
 */

/** What the sandbox activities ask about a trial. */
export interface TrialSandboxes {
  /** The past run and the configuration of the trial, or null when the run is none. */
  trialOfRun(runId: string): Promise<{ pastRunId: string; configuration: BenchmarkConfiguration } | null>;
  /** True when a run took the sandboxes of this start of the trial. */
  isTaken(runId: string): Promise<boolean>;
  /** The snapshots of the past run, at its base commit. They are never the warm snapshots of the product. */
  snapshotsOf(pastRunId: string): WarmSnapshotStore;
}

/** The hosts that serve the repositories, the files, the pages and the packages of GitHub. */
const GITHUB_DOMAINS = ["github.com", "githubusercontent.com", "githubassets.com", "githubapp.com", "github.io", "github.dev", "ghcr.io"];

/**
 * True when an allow list entry reaches GitHub, which holds the original change. `extra` names the
 * GitHub host of an install with its own GitHub server. An entry `*.example.com` covers every host below
 * its domain, so it also counts when its domain is a parent of a GitHub domain.
 */
export const reachesGitHub = (entry: string, extra: readonly string[] = []): boolean => {
  const host = entry.toLowerCase().replace(/\.$/, "");
  const wildcard = host.startsWith("*.");
  const name = wildcard ? host.slice(2) : host;
  return [...GITHUB_DOMAINS, ...extra.map((domain) => domain.toLowerCase())].some((domain) => name === domain || name.endsWith(`.${domain}`) || (wildcard && domain.endsWith(`.${name}`)));
};

/** The credentials of the product without those for a denied host. */
export const withoutHosts = (access: HostCredentialAccess, denied: (host: string) => boolean): HostCredentialAccess => ({
  ...access,
  hosts: access.hosts.filter((host) => !denied(host)),
  bindings: access.bindings.filter((binding) => !denied(binding.host)),
  refreshes: false,
});
