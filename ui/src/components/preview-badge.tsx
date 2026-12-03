import type { ReactNode } from "react";
import previewFeatures from "@/generated/preview-features.json";

/**
 * docs/specs/live-matrix.md, DI-21.396. The slugs of the features whose live check has not passed on
 * a release, which `npm run gen` writes from docs/build/live-matrix.md.
 */
const PREVIEW: Readonly<Record<string, string>> = previewFeatures;

/**
 * A "Preview" badge on the page or the setting of a feature, while any slug it names is in the
 * preview list. A slug that passed every live check shows nothing.
 */
export function PreviewBadge({ features }: { features: string[] }) {
  const open = features.filter((slug) => PREVIEW[slug] !== undefined);
  if (open.length === 0) return null;
  const titles = open.map((slug) => PREVIEW[slug]).join(", ");
  return (
    <span
      className="badge badge-warning"
      data-preview-features={open.join(" ")}
      title={`Not yet seen working live on a release: ${titles}.`}
    >
      Preview
    </span>
  );
}

/** A page or section title with the "Preview" badge of the features it shows. */
export function PreviewTitle({ children, features }: { children: ReactNode; features: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {children}
      <PreviewBadge features={features} />
    </span>
  );
}
