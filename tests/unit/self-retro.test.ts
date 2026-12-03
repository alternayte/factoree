import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decideAutonomy } from "~/domain/refinement/risk.js";
import { checkPrediction, firstReleaseHolding, notSeenSinceOf, type MetricRun } from "~/domain/self-retro/metrics.js";
import { outwardScrub } from "~/domain/self-retro/outward-scrub.js";
import { protectedPathsOf } from "~/domain/self-retro/protected-paths.js";
import { checkSelfFinding, fingerprintOf, type SelfRetroInput } from "~/domain/self-retro/self-finding.js";
import { readSourceArchive } from "~/domain/self-retro/source-archive.js";
import { MAX_REPORT_URL_BYTES, renderReport, reportBodyOf, reportFieldsOf, reportUrlOf } from "~/domain/self-retro/upstream-report.js";
import { unbumpedPromptFiles } from "~/domain/self-retro/self-improvement.js";
import { Redactor } from "~/telemetry/redaction.js";

// docs/specs/self-retro.md. The rules a human cannot check by hand on each finding: what leaves the
// install, which findings Factoree keeps, and how a prediction is judged.

const RUN_A = "0f8e2c1a-1111-4a4a-8a8a-aaaaaaaaaaaa";
const RUN_B = "0f8e2c1a-2222-4a4a-8a8a-bbbbbbbbbbbb";
const RUN_C = "0f8e2c1a-3333-4a4a-8a8a-cccccccccccc";

const SOURCE = ["export const RULES = [", '  "Freeze a check only when the host is on the allow list.",', "];", ""].join("\n");

const input = (workItems: Record<string, string>): SelfRetroInput => ({
  runs: new Map(Object.entries(workItems).map(([id, workItem]) => [id, { workItem, repairs: 1, humanTouches: 2 }])),
  lineAt: (path, line) => (path === "src/prompts/refiner.ts" ? (SOURCE.split("\n")[line - 1] ?? null) : null),
});

const finding = (overrides: Record<string, unknown> = {}) => ({
  kind: "behaviour",
  failureClass: "refiner.egress-blocked-check",
  title: "The refiner freezes checks that egress blocks",
  cause: "The refiner prompt names no allow list.",
  change: "Give the refiner the allow list.",
  runIds: [RUN_A, RUN_B, RUN_C],
  citedLines: [{ path: "src/prompts/refiner.ts", line: 2 }],
  prediction: { metric: "failure_class_rate", direction: "down", amount: 10, regressions: "none" },
  ...overrides,
});

describe("self finding check", () => {
  const three = input({ [RUN_A]: "issue:1", [RUN_B]: "issue:1", [RUN_C]: "issue:2" });

  it("keeps a behaviour finding with 3 runs from 2 work items, a real line and a prediction", () => {
    const checked = checkSelfFinding(finding(), three);
    expect("kept" in checked && checked.kept).toMatchObject({
      failureClass: "refiner.egress-blocked-check",
      counts: { runs: 3, workItems: 2, repairs: 3, humanTouches: 6 },
      citedLines: [{ path: "src/prompts/refiner.ts", line: 2, text: SOURCE.split("\n")[1] }],
      protectedCore: false,
    });
  });

  it("drops a finding that cites a line that does not exist at the running commit", () => {
    expect(checkSelfFinding(finding({ citedLines: [{ path: "src/prompts/refiner.ts", line: 99 }] }), three)).toHaveProperty("dropped");
    expect(checkSelfFinding(finding({ citedLines: [{ path: "src/prompts/gone.ts", line: 1 }] }), three)).toHaveProperty("dropped");
  });

  it("drops a behaviour finding whose three runs share one work item", () => {
    const one = input({ [RUN_A]: "issue:1", [RUN_B]: "issue:1", [RUN_C]: "issue:1" });
    const checked = checkSelfFinding(finding(), one);
    expect("dropped" in checked && checked.dropped.reason).toContain("2 or more work items");
  });

  it("drops a finding that cites a run outside the input, names no number, or names a class off the list", () => {
    expect(checkSelfFinding(finding({ runIds: [RUN_A, RUN_B, "foreign"] }), three)).toHaveProperty("dropped");
    expect(checkSelfFinding(finding({ prediction: null }), three)).toHaveProperty("dropped");
    expect(checkSelfFinding(finding({ prediction: { metric: "cost_per_run", direction: "down", amount: 0 } }), three)).toHaveProperty("dropped");
    expect(checkSelfFinding(finding({ failureClass: "refiner.made-up" }), three)).toHaveProperty("dropped");
    // A defect class names Factoree's code: a behaviour finding cannot name it.
    expect(checkSelfFinding(finding({ failureClass: "factoree.internal-error" }), three)).toHaveProperty("dropped");
  });

  it("keeps a defect finding with one run", () => {
    const checked = checkSelfFinding(finding({ kind: "defect", failureClass: "factoree.publication-failed", runIds: [RUN_A] }), three);
    expect(checked).toHaveProperty("kept");
  });
});

describe("fingerprint", () => {
  it("is the same on two installs for the same kind, class, path and line, whatever the whitespace", () => {
    const first = fingerprintOf({ kind: "behaviour", failureClass: "refiner.egress-blocked-check", path: "src/prompts/refiner.ts", lineText: '  "Freeze a check."' });
    const second = fingerprintOf({ kind: "behaviour", failureClass: "refiner.egress-blocked-check", path: "src/prompts/refiner.ts", lineText: '"Freeze   a check."\t' });
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprintOf({ kind: "defect", failureClass: "refiner.egress-blocked-check", path: "src/prompts/refiner.ts", lineText: '"Freeze a check."' })).not.toBe(first);
  });

  it("comes from the checked finding, so two installs with different run ids agree", () => {
    const a = checkSelfFinding(finding(), input({ [RUN_A]: "issue:1", [RUN_B]: "issue:1", [RUN_C]: "issue:2" }));
    const b = checkSelfFinding(finding({ runIds: ["r1", "r2", "r3"] }), input({ r1: "issue:9", r2: "issue:8", r3: "issue:8" }));
    expect("kept" in a && "kept" in b && a.kept.fingerprint === b.kept.fingerprint).toBe(true);
  });
});

describe("outward scrub", () => {
  const ticket = "When a customer exports the quarterly invoice table the totals column must stay visible";
  const scrub = (text: string) =>
    outwardScrub(text, {
      identifiers: [RUN_A, "FAC-123"],
      names: ["acme/billing-app", "Acme Corp", "billing.acme.internal"],
      sources: [ticket],
      redact: (value) => new Redactor(["sk-live-abc123"]).redactText(value),
    });

  it("removes a seeded ticket sentence, repository, tenant, host, run id, issue key, URL and secret", () => {
    const text =
      `In ${RUN_A} (FAC-123) on acme/billing-app for Acme Corp, the ticket said: when a customer exports the quarterly invoice table the totals column must stay visible. ` +
      "The validator called billing.acme.internal and https://example.com/x?y=1 with sk-live-abc123. The refiner prompt names no allow list.";
    const scrubbed = scrub(text);
    for (const seeded of [RUN_A, "FAC-123", "acme/billing-app", "Acme Corp", "billing.acme.internal", "example.com", "sk-live-abc123", "quarterly invoice table"]) {
      expect(scrubbed).not.toContain(seeded);
    }
    expect(scrubbed).toContain("[removed]");
    expect(scrubbed).toContain("The refiner prompt names no allow list.");
  });

  it("keeps a run of fewer than 8 words that a source shares", () => {
    expect(scrub("the totals column must stay visible")).toBe("the totals column must stay visible");
  });
});

describe("upstream report URL", () => {
  const report = renderReport("alternayte/factoree", {
    kind: "behaviour",
    failureClass: "refiner.egress-blocked-check",
    fingerprint: "a1b2c3d4e5f6",
    factoreeVersion: "0.35.0",
    factoreeCommit: "abc1234",
    modifiedBuild: false,
    title: "The refiner freezes blocked checks",
    cause: "cause",
    change: "change",
    citedLines: [{ path: "src/prompts/refiner.ts", line: 2, text: "x" }],
    counts: { runs: 3, workItems: 2, repairs: 3, humanTouches: 6 },
    prediction: { metric: "failure_class_rate", direction: "down", amount: 10, regressions: "" },
    roles: ["refiner: claude, claude-sonnet-4"],
  });

  it("opens the form with the title, each field and the marker line", () => {
    const url = new URL(reportUrlOf("alternayte/factoree", report.title, report.fields).url);
    expect(url.origin + url.pathname).toBe("https://github.com/alternayte/factoree/issues/new");
    expect(url.searchParams.get("template")).toBe("self-retro-report.yml");
    expect(url.searchParams.get("marker")).toBe("<!-- factoree-self-retro fingerprint=a1b2c3d4e5f6 version=0.35.0 -->");
    expect(url.searchParams.get("cited-lines")).toContain("/blob/v0.35.0/src/prompts/refiner.ts#L2");
  });

  it("opens the form with the title only when the encoded URL passes the cut", () => {
    const long = { ...report.fields, cause: "x ".repeat(MAX_REPORT_URL_BYTES) };
    const cut = reportUrlOf("alternayte/factoree", report.title, long);
    expect(cut.cut).toBe(true);
    expect(new URL(cut.url).searchParams.get("cause")).toBeNull();
    expect(new URL(cut.url).searchParams.get("title")).toBe(report.title);
  });

  it("reads the fields of an edited body back by their headings", () => {
    const edited = reportBodyOf(report.fields).replace("change", "a better change");
    expect(reportFieldsOf(edited)).toMatchObject({ change: "a better change", kind: "behaviour" });
  });
});

const run = (id: string, version: string, failed: boolean): MetricRun => ({
  id,
  status: failed ? "FAILED" : "READY_FOR_HUMAN",
  repairCount: 0,
  hungSessions: 0,
  costUsd: 1,
  humanTouches: 0,
  factoreeVersion: version,
  factoreeCommit: `commit-${version}`,
  endedAt: "2026-12-01T00:00:00.000Z",
  promptVersions: [],
  evidence: { failureReason: null, events: failed ? [{ stage: "VALIDATING", role: "validator", kind: "command_failed", detail: { deniedHosts: ["x"] } }] : [], repairCauses: [], hungRoles: [] },
});

describe("prediction check", () => {
  const prediction = { metric: "failure_class_rate" as const, direction: "down" as const, amount: 10, regressions: "" };
  const releaseAt = new Date("2026-12-01T00:00:00Z");
  const runs = (count: number, version: string, failedShare: number) => Array.from({ length: count }, (_, at) => run(`${version}-${at}`, version, at < count * failedShare));
  const check = (before: MetricRun[], after: MetricRun[], now = new Date("2026-12-02T00:00:00Z")) =>
    checkPrediction({ prediction, failureClass: "refiner.egress-blocked-check", release: "0.36.0", releaseAt, now, before, after });

  it("waits until the release served 20 runs or 14 days", () => {
    expect(check(runs(20, "0.35.0", 0.5), runs(19, "0.36.0", 0))).toBeNull();
  });

  it("is held when the metric moved by the amount, and not held when it did not", () => {
    expect(check(runs(20, "0.35.0", 0.5), runs(20, "0.36.0", 0))?.state).toBe("held");
    expect(check(runs(20, "0.35.0", 0.5), runs(20, "0.36.0", 0.45))?.state).toBe("not_held");
  });

  it("is too few runs after 14 days with fewer than 20 runs", () => {
    expect(check(runs(20, "0.35.0", 0.5), runs(5, "0.36.0", 0), new Date("2026-12-20T00:00:00Z"))?.state).toBe("too_few_runs");
  });
});

describe("after a release", () => {
  const runs = (count: number, version: string, failedShare: number) =>
    Array.from({ length: count }, (_, at) => run(`${version}-${at}`, version, at < count * failedShare));

  it("takes the oldest release whose build commit holds the merge commit", () => {
    const commits = ["commit-0.37.0", "commit-0.36.0", "merge", "commit-0.35.0"];
    expect(firstReleaseHolding(commits, "merge", [...runs(2, "0.35.0", 0), ...runs(2, "0.37.0", 0), ...runs(2, "0.36.0", 0)])?.release).toBe("0.36.0");
    expect(firstReleaseHolding(commits, "merge", runs(2, "0.35.0", 0))).toBeNull();
    expect(firstReleaseHolding(commits, "unknown-merge", runs(2, "0.37.0", 0))).toBeNull();
  });

  it("says not seen since a release only from the runs of newer releases", () => {
    expect(notSeenSinceOf("refiner.egress-blocked-check", "0.35.0", [...runs(5, "0.35.0", 1), ...runs(3, "0.36.0", 0)])).toEqual({ since: "0.36.0" });
    expect(notSeenSinceOf("refiner.egress-blocked-check", "0.35.0", runs(3, "0.36.0", 0.4))).toBe("seen");
    expect(notSeenSinceOf("refiner.egress-blocked-check", "0.35.0", runs(2, "0.36.0", 0))).toBe("unknown");
    expect(notSeenSinceOf("refiner.unused-rule", "0.35.0", runs(5, "0.36.0", 0))).toBe("unknown");
  });
});

describe("protected core and the L2 lock", () => {
  it("names the protected paths of a self pull request", () => {
    expect(protectedPathsOf(["src/prompts/refiner.ts", "src/domain/validation/validation-plan.ts", "checks/live-matrix.sh", ".github/workflows/ci.yml", "justfile"])).toEqual([
      "src/domain/validation/validation-plan.ts",
      "checks/live-matrix.sh",
      ".github/workflows/ci.yml",
      "justfile",
    ]);
  });

  it("caps a self-improvement work item at L2 when the product holds no cap for it", () => {
    expect(decideAutonomy({ defaultLevel: "L4", labels: ["Self-Improvement"], riskCaps: { "self-improvement": "L4" }, labelsUnreadable: false }).level).toBe("L2");
  });

  it("names a changed prompt whose version constant did not change", () => {
    const diff = [
      "diff --git a/src/prompts/refiner.ts b/src/prompts/refiner.ts",
      "--- a/src/prompts/refiner.ts",
      "+++ b/src/prompts/refiner.ts",
      "@@ -10 +10 @@",
      '-  "Old rule."',
      '+  "New rule."',
      "diff --git a/src/prompts/reviewer.ts b/src/prompts/reviewer.ts",
      "--- a/src/prompts/reviewer.ts",
      "+++ b/src/prompts/reviewer.ts",
      "@@ -4 +4 @@",
      '-export const REVIEWER_PROMPT_VERSION = "reviewer@8";',
      '+export const REVIEWER_PROMPT_VERSION = "reviewer@9";',
      "diff --git a/src/prompts/egress.ts b/src/prompts/egress.ts",
      "--- a/src/prompts/egress.ts",
      "+++ b/src/prompts/egress.ts",
      "@@ -2 +2 @@",
      '-  "Old egress line."',
      '+  "New egress line."',
    ].join("\n");
    const files = new Map([
      ["src/prompts/refiner.ts", 'import { egressBody } from "./egress.js";\nexport const REFINER_PROMPT_VERSION = "refiner@16";'],
      ["src/prompts/reviewer.ts", 'export const REVIEWER_PROMPT_VERSION = "reviewer@9";'],
      ["src/prompts/implementer.ts", 'import { egressBody } from "./egress.js";\nexport const IMPLEMENTER_PROMPT_VERSION = "implementer/15";'],
      // A helper declares no version: its own diff needs none, and each prompt that imports it does.
      ["src/prompts/egress.ts", "export const egressBody = () => '';"],
      ["src/prompts/context-files.ts", "export const contextFilesBody = () => '';"],
    ]);
    expect(unbumpedPromptFiles(diff, files)).toEqual([
      "src/prompts/refiner.ts",
      "src/prompts/implementer.ts (it imports the changed src/prompts/egress.ts)",
    ]);
  });
});

describe("source archive", () => {
  it("reads a line of a file of a gzipped tar", () => {
    const header = Buffer.alloc(512);
    header.write("src/prompts/refiner.ts", 0);
    header.write("0000644\0", 100);
    const content = Buffer.from(SOURCE);
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("        ", 148);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    const body = Buffer.concat([content, Buffer.alloc(512 - (content.length % 512))]);
    const archive = readSourceArchive(gzipSync(Buffer.concat([header, body, Buffer.alloc(1024)])));
    expect(archive.lineAt("src/prompts/refiner.ts", 2)).toBe(SOURCE.split("\n")[1]);
    expect(archive.lineAt("src/prompts/refiner.ts", 4)).toBeNull();
  });
});
