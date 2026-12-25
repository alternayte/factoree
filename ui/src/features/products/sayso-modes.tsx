import { useQuery } from "@tanstack/react-query";
import { getProductSaysoModesOptions } from "@/api/@tanstack/react-query.gen";
import { Badge, ErrorAlert, Skeleton } from "@/components/layout";

/**
 * docs/specs/sayso-integration.md. The Sayso mode of each repository of the product. The modes off and
 * shadow turn the early review off, and Sayso owns them, so the list says what each one does.
 */
export function SaysoModes({ productId, linearWorkspaceId, enabled }: { productId: string; linearWorkspaceId: string; enabled: boolean }) {
  const modes = useQuery({ ...getProductSaysoModesOptions({ path: { id: productId }, query: { linearWorkspaceId } }), enabled });
  if (!enabled) return null;
  if (modes.isPending) return <Skeleton className="mt-3 h-3 w-64" />;
  if (modes.error) return <ErrorAlert error={modes.error} title="The Sayso modes did not load" />;
  if (!modes.data.connected || modes.data.repositories.length === 0) return null;
  return (
    <div className="mt-3">
      <h3 className="t-label text-mute">Sayso mode of each repository</h3>
      <ul className="mt-1 space-y-1 text-sm">
        {modes.data.repositories.map((repository) => (
          <li key={repository.repositoryFullName} className="flex flex-wrap items-center gap-2">
            <code className="break-all">{repository.repositoryFullName}</code>
            <Badge tone={repository.earlyReview ? "success" : "neutral"}>{repository.mode ?? "unknown"}</Badge>
            {repository.earlyReview ? null : (
              <span className="t-hint">
                {repository.problem === null ? "No early review in this mode. Set comment or gate in Sayso." : `${repository.problem.replace(/[.\s]+$/, "")}.`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
