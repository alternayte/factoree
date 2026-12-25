import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { startLinearInstall } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Alert, ErrorAlert } from "@/components/layout";
import type { Membership } from "@/lib/session";

/** Issue #273. Linear refuses the stored token, so no issue reaches Factoree and no result reaches Linear. */
export function LinearTokenAlert({ workspace }: { workspace: Membership }) {
  if (!workspace.linearTokenRefused) return null;
  return (
    <Alert tone="danger" title="Linear refuses the token of this workspace" className="mb-4">
      Factoree cannot read or write in {workspace.workspaceName}. An admin of the setup workspace reconnects it on the{" "}
      <Link to="/workspaces" className="link">
        Workspaces page
      </Link>
      .
    </Alert>
  );
}

/** Opens the Linear consent page, which returns a new token for the workspace the person picks there. */
export function ReconnectButton() {
  const install = useMutation({
    mutationFn: async () => (await startLinearInstall({ throwOnError: true })).data,
    onSuccess: ({ url }) => window.location.assign(url),
  });
  return (
    <>
      <Button size="sm" mutation={install} onClick={() => install.mutate()}>
        Reconnect
      </Button>
      <ErrorAlert error={install.error} />
    </>
  );
}
