import type { CitedLine, Prediction, SelfFindingCounts } from "./self-finding.js";
import { predictionSentence } from "./self-finding.js";

/**
 * docs/specs/self-retro.md, DI-21.438. "Report to Factoree" opens the issue form
 * `.github/ISSUE_TEMPLATE/self-retro-report.yml` of the upstream repository with the title and the
 * form fields in the URL. Factoree calls no GitHub API: the admin's browser opens the URL. Each
 * field id here is the id of a text field of the form, which the URL prefills.
 */

export const REPORT_TEMPLATE = "self-retro-report.yml";

/** GitHub answers 414 above its URL limit, so a longer encoded URL opens with the title only. */
export const MAX_REPORT_URL_BYTES = 8_000;

/** The form fields in the order of the form. `label` is the heading GitHub renders in the body. */
export const REPORT_FIELDS = [
  { id: "marker", label: "Marker" },
  { id: "kind", label: "Kind" },
  { id: "failure-class", label: "Failure class" },
  { id: "version", label: "Factoree version" },
  { id: "build", label: "Build" },
  { id: "roles", label: "Runner and model family per role" },
  { id: "cited-lines", label: "Cited lines" },
  { id: "counts", label: "Counts" },
  { id: "prediction", label: "Prediction" },
  { id: "cause", label: "Cause" },
  { id: "change", label: "Change" },
] as const;
export type ReportFieldId = (typeof REPORT_FIELDS)[number]["id"];

export interface ReportFinding {
  kind: string;
  failureClass: string;
  fingerprint: string;
  factoreeVersion: string;
  factoreeCommit: string;
  modifiedBuild: boolean;
  /** The outward-scrubbed title, cause and change. */
  title: string;
  cause: string;
  change: string;
  citedLines: readonly CitedLine[];
  counts: SelfFindingCounts;
  prediction: Prediction;
  /** The runner and model family per involved role, such as `implementer: claude, claude-sonnet`. */
  roles: readonly string[];
}

export interface RenderedReport {
  title: string;
  fields: Record<ReportFieldId, string>;
}

/** The marker line an upstream triage reads, whatever labels the reporter may set. */
export const markerLine = (fingerprint: string, version: string): string => `<!-- factoree-self-retro fingerprint=${fingerprint} version=${version} -->`;

/** A model id without its date or size suffix: the family, which is Factoree's config, not client data. */
export const modelFamilyOf = (model: string | null): string => {
  if (model === null || model.trim() === "") return "default";
  const name = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
  return name.replace(/[-@]\d{8}$/, "").replace(/[-@](latest|\d{4}-\d{2}-\d{2})$/, "");
};

/** A cited line as a permalink at the release tag, or at the commit of a modified build. */
const permalink = (upstream: string, finding: Pick<ReportFinding, "factoreeVersion" | "factoreeCommit" | "modifiedBuild">, line: CitedLine): string => {
  const ref = finding.modifiedBuild || !/^\d+\.\d+\.\d+/.test(finding.factoreeVersion) ? finding.factoreeCommit : `v${finding.factoreeVersion}`;
  return `https://github.com/${upstream}/blob/${ref}/${line.path}#L${line.line}`;
};

/** docs/specs/self-retro.md. The report of one self finding, from its typed fields and its scrubbed prose. */
export const renderReport = (upstream: string, finding: ReportFinding): RenderedReport => ({
  title: `[self retro] ${finding.title}`,
  fields: {
    marker: markerLine(finding.fingerprint, finding.factoreeVersion),
    kind: finding.kind,
    "failure-class": finding.failureClass,
    version: `${finding.factoreeVersion} (${finding.factoreeCommit})`,
    build: finding.modifiedBuild ? "modified build" : "upstream release",
    roles: finding.roles.length === 0 ? "none recorded" : finding.roles.map((role) => `- ${role}`).join("\n"),
    "cited-lines": finding.citedLines.map((line) => `- ${permalink(upstream, finding, line)}\n  \`${line.text.trim().slice(0, 300)}\``).join("\n"),
    counts: `runs ${finding.counts.runs}, work items ${finding.counts.workItems}, repairs ${finding.counts.repairs}, human touches ${finding.counts.humanTouches}`,
    prediction: predictionSentence(finding.prediction),
    cause: finding.cause,
    change: finding.change,
  },
});

/** The body as GitHub renders a form: one `### Label` heading per field. The dialog edits this text. */
export const reportBodyOf = (fields: Record<ReportFieldId, string>): string =>
  REPORT_FIELDS.map((field) => `### ${field.label}\n\n${fields[field.id]}`).join("\n\n");

/** The fields of an edited body, by their headings. A field whose heading is gone is empty. */
export const reportFieldsOf = (body: string): Record<ReportFieldId, string> => {
  const fields = Object.fromEntries(REPORT_FIELDS.map((field) => [field.id, ""])) as Record<ReportFieldId, string>;
  const byLabel = new Map<string, ReportFieldId>(REPORT_FIELDS.map((field) => [field.label.toLowerCase(), field.id]));
  let current: ReportFieldId | null = null;
  const lines: string[] = [];
  const flush = () => {
    if (current !== null) fields[current] = lines.join("\n").trim();
    lines.length = 0;
  };
  for (const line of body.split("\n")) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    const id = heading === null ? undefined : byLabel.get(heading[1]!.toLowerCase());
    if (id !== undefined) {
      flush();
      current = id;
      continue;
    }
    lines.push(line);
  }
  flush();
  return fields;
};

export interface ReportUrl {
  url: string;
  /** True when the full URL passed MAX_REPORT_URL_BYTES, so the URL holds the title only. */
  cut: boolean;
}

/**
 * The new-issue URL of the form, with the title and each field. An encoded URL longer than
 * MAX_REPORT_URL_BYTES opens the form with the title only, and the dialog offers "Copy body".
 */
export const reportUrlOf = (upstream: string, title: string, fields: Record<ReportFieldId, string>): ReportUrl => {
  const base = `https://github.com/${upstream}/issues/new`;
  const titleOnly = new URLSearchParams({ template: REPORT_TEMPLATE, title });
  const full = new URLSearchParams({ template: REPORT_TEMPLATE, title });
  for (const field of REPORT_FIELDS) full.set(field.id, fields[field.id]);
  const url = `${base}?${full.toString()}`;
  if (Buffer.byteLength(url, "utf8") <= MAX_REPORT_URL_BYTES) return { url, cut: false };
  return { url: `${base}?${titleOnly.toString()}`, cut: true };
};

/** The upstream issue search for one fingerprint, so a reporter adds a thumbs-up instead of a duplicate. */
export const reportSearchUrlOf = (upstream: string, fingerprint: string): string =>
  `https://github.com/${upstream}/issues?${new URLSearchParams({ q: `is:issue "fingerprint=${fingerprint}"` }).toString()}`;
