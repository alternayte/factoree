import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { listWorkspacesQueryKey } from "@/api/@tanstack/react-query.gen";
import { putGitHubInstallation } from "@/api/sdk.gen";
import { Button } from "@/components/button";
import { Field, Input } from "@/components/form";
import { ErrorAlert } from "@/components/layout";

/** Binds an installation of the GitHub App that was made after setup. */
export function GitHubInstallationForm({ linearWorkspaceId }: { linearWorkspaceId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const add = useMutation({
    mutationFn: async () => putGitHubInstallation({ body: { linearWorkspaceId, githubInstallationId: id.trim() }, throwOnError: true }),
    onSuccess: async () => {
      setId("");
      setOpen(false);
      await qc.invalidateQueries({ queryKey: listWorkspacesQueryKey() });
    },
  });
  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="mt-1" onClick={() => setOpen(true)}>
        Add installation
      </Button>
    );
  }
  return (
    <form
      className="mt-2 flex min-w-56 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        add.mutate();
      }}
    >
      <Field label="Installation id" hint="The number at the end of the installation URL on GitHub.">
        {(props) => <Input {...props} mono inputMode="numeric" pattern="[0-9]+" required value={id} onChange={(e) => setId(e.target.value)} />}
      </Field>
      <ErrorAlert error={add.error} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" mutation={add}>
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
