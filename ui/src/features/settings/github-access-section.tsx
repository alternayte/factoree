import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { getInstallGitHubAccessOptions } from "@/api/@tanstack/react-query.gen";
import type { GetInstallGitHubAccessResponse } from "@/api/types.gen";
import { Alert, Empty, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";

type Installation = GetInstallGitHubAccessResponse["installations"][number];

const permissionText = (permission: Installation["missingPermissions"][number]): string =>
  `${permission.name}: ${permission.required}${permission.granted ? ` (has ${permission.granted})` : ""}`;

/**
 * docs/specs/pr-live-state.md, DI-21.406. Each GitHub App installation of the caller's workspaces
 * that has not accepted a permission or an event the App asks for, such as `checks: write` for the
 * `Factoree` state check, with the link where an owner accepts it.
 */
export function GitHubAccessSection() {
  const access = useQuery(getInstallGitHubAccessOptions());
  const installations = access.data?.installations ?? [];
  const lacking = installations.filter(
    (installation) => installation.error !== null || installation.missingPermissions.length > 0 || installation.missingEvents.length > 0,
  );
  return (
    <Section
      title={<PreviewTitle features={["pr-live-state"]}>GitHub App installations</PreviewTitle>}
      description="An installation keeps its old permissions until an owner accepts the new ones on GitHub."
    >
      {access.isPending ? <SkeletonRows rows={2} label="Loading the GitHub App installations" /> : null}
      <ErrorAlert error={access.error} title="The GitHub App installations did not load" />
      {access.data && installations.length === 0 ? <Empty>No workspace of yours holds a GitHub App installation.</Empty> : null}
      {access.data && installations.length > 0 && lacking.length === 0 ? (
        <Alert tone="success">Each installation accepted every permission and event the App asks for.</Alert>
      ) : null}
      {lacking.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {lacking.map((installation) => (
            <li key={installation.installationId}>
              <Alert tone="warning" title={`Installation ${installation.accountLogin ?? installation.installationId}`}>
                {installation.error ? <p>{installation.error}</p> : null}
                {installation.missingPermissions.length > 0 ? (
                  <p>
                    Not accepted: <span className="font-mono">{installation.missingPermissions.map(permissionText).join(", ")}</span>.
                  </p>
                ) : null}
                {installation.missingEvents.length > 0 ? (
                  <p>
                    Events not accepted: <span className="font-mono">{installation.missingEvents.join(", ")}</span>.
                  </p>
                ) : null}
                {installation.missingPermissions.some((permission) => permission.name === "checks") ? (
                  <p>Until it accepts checks: write, Factoree shows no Factoree check run on its pull requests there.</p>
                ) : null}
                {installation.settingsUrl ? (
                  <a className="link inline-flex items-center gap-1" href={installation.settingsUrl} target="_blank" rel="noreferrer">
                    Accept them on the installation page <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                  </a>
                ) : null}
              </Alert>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
