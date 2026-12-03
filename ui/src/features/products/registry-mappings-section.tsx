import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { listRegistryMappingsOptions, listRegistryMappingsQueryKey } from "@/api/@tanstack/react-query.gen";
import { putRegistryMappings } from "@/api/sdk.gen";
import type { ListRegistryMappingsResponse } from "@/api/types.gen";
import { Button } from "@/components/button";
import { Confirm } from "@/components/confirm";
import { Field, Input, Select } from "@/components/form";
import { Badge, Empty, ErrorAlert, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";

type Mapping = ListRegistryMappingsResponse["mappings"][number];
type Kind = Mapping["kind"];

const MAX_MAPPINGS = 16;

const KINDS: { value: Kind; label: string; source: string; sourceHint: string; target: string; targetHint: string }[] = [
  {
    value: "url",
    label: "URL prefix",
    source: "Private URL prefix",
    sourceHint: "The start of each URL the sandbox cannot reach, ending with /, such as https://pkgs.dev.azure.com/acme/_packaging/feed/.",
    target: "Target URL prefix",
    targetHint: "The start of the URL that replaces it, ending with /. Add a host credential for its host when it needs one.",
  },
  {
    value: "go",
    label: "Go module path",
    source: "Module path prefix",
    sourceHint: "A Go module path prefix with no wildcard, such as git.acme.example/team.",
    target: "GOPROXY URL",
    targetHint: "A Go module proxy the sandbox can reach. go.sum still checks each module.",
  },
];

const kindOf = (kind: Kind) => KINDS.find((entry) => entry.value === kind) ?? KINDS[0]!;
const keyOf = (mapping: Mapping) => `${mapping.kind}:${mapping.source}`;

/**
 * docs/specs/registry-mapping.md. The private package sources that every sandbox of the product
 * reaches through a target. Factoree applies them in each sandbox and never commits them.
 */
export function RegistryMappingsSection({
  productId,
  linearWorkspaceId,
  canEdit,
}: {
  productId: string;
  linearWorkspaceId: string;
  canEdit: boolean;
}) {
  const qc = useQueryClient();
  const options = { path: { id: productId }, query: { linearWorkspaceId } };
  const list = useQuery(listRegistryMappingsOptions(options));
  const [editing, setEditing] = useState<Mapping | "new" | null>(null);
  const [removing, setRemoving] = useState<Mapping | null>(null);
  const mappings = list.data?.mappings ?? [];

  const save = useMutation({
    mutationFn: async (next: Mapping[]) => putRegistryMappings({ ...options, body: { mappings: next }, throwOnError: true }),
    onSuccess: (response) => {
      qc.setQueryData(listRegistryMappingsQueryKey(options), response.data);
      setEditing(null);
      setRemoving(null);
    },
  });

  return (
    <Section
      title={<PreviewTitle features={["registry-mapping"]}>Registry mappings</PreviewTitle>}
      description="Private package sources that the sandbox cannot reach, each pointed to a target it can reach. Factoree applies them in every sandbox and maps them back in the patch, so the repository and the pull request keep the private sources."
      actions={
        canEdit && editing === null && mappings.length < MAX_MAPPINGS ? (
          <Button size="sm" onClick={() => setEditing("new")}>
            Add mapping
          </Button>
        ) : null
      }
    >
      {editing !== null ? (
        <MappingForm
          key={editing === "new" ? "new" : keyOf(editing)}
          existing={editing === "new" ? null : editing}
          mutation={save}
          onSubmit={(input) => {
            const index = editing === "new" ? -1 : mappings.findIndex((mapping) => keyOf(mapping) === keyOf(editing));
            const next = mappings.filter((_, position) => position !== index);
            next.splice(index < 0 ? next.length : index, 0, input);
            save.mutate(next);
          }}
          onCancel={() => {
            save.reset();
            setEditing(null);
          }}
        />
      ) : null}
      {list.isPending ? <SkeletonRows label="Loading the registry mappings" /> : null}
      <ErrorAlert error={list.error} title="The registry mappings did not load" />
      {editing === null ? <ErrorAlert error={save.error} /> : null}
      {list.data && mappings.length === 0 && editing === null ? <Empty>No registry mappings.</Empty> : null}
      {mappings.length > 0 ? (
        <ul className="stagger -my-2 divide-y divide-hairline">
          {mappings.map((mapping) => (
            <li key={keyOf(mapping)} className="flex flex-col gap-1 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="t-value min-w-0 flex-1 basis-full break-all text-ink sm:basis-0">{mapping.source}</span>
                <Badge>{kindOf(mapping.kind).label}</Badge>
                {canEdit ? (
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(mapping)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setRemoving(mapping)}>
                      Remove
                    </Button>
                  </span>
                ) : null}
              </div>
              <span className="t-hint break-all">
                {mapping.kind === "go" ? `through GOPROXY ${mapping.target}` : `to ${mapping.target}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <Confirm
        open={removing !== null}
        title={`Remove the registry mapping for ${removing?.source ?? ""}?`}
        confirmLabel="Remove mapping"
        mutation={save}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && save.mutate(mappings.filter((mapping) => keyOf(mapping) !== keyOf(removing)))}
      >
        Sandboxes that start after this use the private source as the repository names it. The next setup runs again.
      </Confirm>
    </Section>
  );
}

function MappingForm({
  existing,
  mutation,
  onSubmit,
  onCancel,
}: {
  existing: Mapping | null;
  mutation: ReturnType<typeof useMutation<unknown, Error, Mapping[]>>;
  onSubmit: (input: Mapping) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<Kind>(existing?.kind ?? "url");
  const [source, setSource] = useState(existing?.source ?? "");
  const [target, setTarget] = useState(existing?.target ?? "");
  const labels = kindOf(kind);

  return (
    <form
      className="enter mb-4 flex flex-col gap-4 rounded-control border border-hairline-strong bg-raised/50 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit({ kind, source: source.trim(), target: target.trim() });
      }}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-3.5">
        <Field label="Kind">
          {(props) => (
            <Select {...props} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
              {KINDS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={labels.source} hint={labels.sourceHint}>
          {(props) => <Input {...props} mono required autoComplete="off" value={source} onChange={(e) => setSource(e.target.value)} />}
        </Field>
        <Field label={labels.target} hint={labels.targetHint}>
          {(props) => <Input {...props} mono required autoComplete="off" value={target} onChange={(e) => setTarget(e.target.value)} />}
        </Field>
      </div>
      <ErrorAlert error={mutation.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" mutation={mutation}>
          {existing ? "Save mapping" : "Add mapping"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
