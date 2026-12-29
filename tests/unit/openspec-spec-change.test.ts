import { describe, expect, it } from "vitest";
import { designRecordOf, gateSpecChanges, mergeDeltaFiles, parseDeltaFile, parseDesignFile, renderChange, type SpecChangeProposal } from "~/domain/openspec/spec-change.js";

const BILLING = [
  "# billing Specification",
  "",
  "## Purpose",
  "",
  "Bills customers once a month for the plan they hold.",
  "",
  "## Requirements",
  "",
  "### Requirement: Monthly invoice",
  "The system SHALL send one invoice each month.",
  "",
  "#### Scenario: First of the month",
  "- **WHEN** the month starts",
  "- **THEN** the customer gets one invoice",
  "",
].join("\n");

const gate = (proposal: Omit<SpecChangeProposal, "repository">, frozen = 2) =>
  gateSpecChanges({
    proposals: [{ repository: "acme/app", ...proposal }],
    repositories: [{ repository: "acme/app", specs: new Map([["billing", BILLING]]), treeDigest: "digest" }],
    criterionAt: (position) => (position <= frozen ? `AC-R${String(position)}` : null),
    name: "fac-7-invoice-pdf",
    title: "FAC-7 Invoice PDF",
    workItemUrl: "https://linear.app/acme/issue/FAC-7/invoice-pdf",
    archiveDate: "2026-12-18",
  });

const requirement = (statement: string, criterion = 1) => ({
  name: "Invoice PDF",
  statement,
  scenarios: [{ name: "Email holds the PDF", steps: ["WHEN an invoice is sent", "THEN the email has one PDF attachment"], criterion }],
});

describe("gateSpecChanges", () => {
  it("does not freeze a requirement over the statement limit, and names the fault", () => {
    const long = `The system SHALL attach ${"one more word ".repeat(12)}to the email.`;
    const gated = gate({ why: "Customers need a file copy.", capabilities: [{ capability: "billing", purpose: null, added: [requirement(long)], modified: [], removed: [] }] });
    expect(gated.changes[0]?.capabilities).toEqual([]);
    expect(gated.faults.map((fault) => fault.problem)).toContainEqual(expect.stringMatching(/has \d+ words\. The limit is 25\./));
  });

  it("refuses a filler word and a scenario that cites a criterion that does not freeze", () => {
    const gated = gate({
      why: "Customers need a file copy.",
      capabilities: [
        { capability: "billing", purpose: null, added: [requirement("The system SHALL seamlessly attach a PDF of the invoice.", 3)], modified: [], removed: [] },
      ],
    });
    const problems = gated.faults.map((fault) => fault.problem).join("\n");
    expect(problems).toContain('uses the filler word "seamlessly"');
    expect(problems).toContain("cites criterion 3, which does not freeze");
  });

  it("freezes a modified requirement with the scenario it keeps from the base spec", () => {
    const gated = gate({
      why: "Customers need a file copy.",
      capabilities: [
        {
          capability: "billing",
          purpose: null,
          added: [],
          modified: [{ ...requirement("The system SHALL send one invoice on the first day of each month."), name: "Monthly invoice", keep: ["First of the month"] }],
          removed: [],
        },
      ],
    });
    expect(gated.faults).toEqual([]);
    const scenarios = gated.changes[0]?.capabilities[0]?.modified[0]?.scenarios ?? [];
    expect(scenarios.map((scenario) => [scenario.name, scenario.criterion])).toEqual([
      ["First of the month", null],
      ["Email holds the PDF", "AC-R1"],
    ]);
  });

  // DI-21.718. FAC-169 failed, because OpenSpec refuses a modified requirement that drops a scenario.
  it("refuses a modified requirement that drops a scenario of the base spec", () => {
    const modified = { ...requirement("The system SHALL send one invoice on the first day of each month."), name: "Monthly invoice", keep: [] };
    const change = (added: (typeof modified)[], changed: (typeof modified)[]) =>
      gate({ why: "Customers need a file copy.", capabilities: [{ capability: "billing", purpose: null, added, modified: changed, removed: [] }] });
    const gated = change([], [modified]);
    expect(gated.changes[0]?.capabilities).toEqual([]);
    expect(gated.faults.map((fault) => fault.problem).join("\n")).toContain('drops the scenario "First of the month"');
    // A new text under the same scenario name replaces it, and OpenSpec takes that.
    const rewritten = { ...modified, scenarios: modified.scenarios.map((scenario) => ({ ...scenario, name: "First of the month" })) };
    expect(change([], [rewritten]).faults).toEqual([]);
  });

  it("writes a skip_specs change when no requirement freezes", () => {
    const gated = gate({ why: "The build gets faster.", capabilities: [] });
    const rendered = renderChange(gated.changes[0]!);
    expect(rendered.files[".openspec.yaml"]).toBe("schema: factoree\nskip_specs: true\n");
    expect(rendered.capabilities).toEqual([]);
  });
});

describe("renderChange", () => {
  it("merges the earlier change of a pull request, and a later block replaces the same requirement", () => {
    const gated = gate({ why: "Customers need a file copy.", capabilities: [{ capability: "billing", purpose: null, added: [requirement("The system SHALL attach a PDF of the invoice to the invoice email.")], modified: [], removed: [] }] });
    const earlier = parseDeltaFile(
      [
        "## ADDED Requirements",
        "",
        "### Requirement: Invoice PDF",
        "The system SHALL attach an old PDF.",
        "",
        "#### Scenario: Old",
        "- **WHEN** x",
        "- **THEN** y",
        "",
        "### Requirement: Invoice subject",
        "The system SHALL put the invoice number in the subject.",
        "",
        "#### Scenario: Subject",
        "- **WHEN** an invoice is sent",
        "- **THEN** the subject holds its number",
      ].join("\n"),
    );
    const rendered = renderChange(gated.changes[0]!, new Map([["billing", earlier]]));
    const spec = rendered.files["specs/billing/spec.md"] ?? "";
    expect(spec).toContain("### Requirement: Invoice subject");
    expect(spec).toContain("The system SHALL attach a PDF of the invoice to the invoice email.");
    expect(spec).not.toContain("an old PDF");
    expect(rendered.files["proposal.md"]).toContain("# FAC-7 Invoice PDF");
  });
});

describe("mergeDeltaFiles", () => {
  it("keeps a requirement the pull request added as an addition when a follow-up modifies or removes it", () => {
    const earlier = { purpose: "P", blocks: [{ section: "ADDED" as const, name: "A", text: "old A" }, { section: "ADDED" as const, name: "B", text: "old B" }] };
    const later = { purpose: null, blocks: [{ section: "MODIFIED" as const, name: "A", text: "new A" }, { section: "REMOVED" as const, name: "B", text: "gone" }] };
    expect(mergeDeltaFiles(earlier, later)).toEqual({ purpose: "P", blocks: [{ section: "ADDED", name: "A", text: "new A" }] });
  });
});

describe("designRecordOf (docs/specs/openspec-design-record.md)", () => {
  const source = { repository: "acme/app", path: "docs/adr/0003-queue.md", sha: "abcdef1234", ref: "r" };

  it("writes no record for a run that decided nothing beyond the proposal or only chose the commit type", () => {
    expect(designRecordOf({ goal: "Export invoices.", contextItems: [{ ...source, authority: "source_code" }], decisions: [] })).toBeNull();
    expect(designRecordOf({ goal: "Export invoices.", contextItems: [], decisions: [{ kind: "commit_type", statement: 'chose the commit type "feat"', reason: "the ticket adds behaviour" }] })).toBeNull();
  });

  it("sorts frozen data into the spec-driven sections and renders design.md", () => {
    const record = designRecordOf({
      goal: "Export invoices.",
      contextItems: [{ ...source, authority: "accepted_adr" }],
      decisions: [
        { kind: "refiner", statement: 'answered "Which format?" with "CSV"', reason: "the ticket names a spreadsheet" },
        { kind: "not_built", statement: 'did not build "PDF export"', reason: "no ticket sentence implies it" },
        { kind: "dropped", statement: 'dropped the criterion "looks clean"', reason: "no automated check can prove it" },
      ],
    });
    expect(record).toEqual({
      context: ["acme/app docs/adr/0003-queue.md@abcdef1 (accepted_adr)"],
      goals: ["Export invoices."],
      nonGoals: ["PDF export"],
      decisions: ['Factoree answered "Which format?" with "CSV", because the ticket names a spreadsheet.'],
      risks: ['Factoree dropped the criterion "looks clean", because no automated check can prove it.'],
    });
    const gated = gate({ why: "Customers need a file copy.", capabilities: [] });
    const design = renderChange({ ...gated.changes[0]!, design: record! }).files["design.md"] ?? "";
    expect([...parseDesignFile(design).keys()]).toEqual(["Context", "Goals / Non-Goals", "Decisions", "Risks / Trade-offs"]);
  });

  it("merges the earlier record of a pull request line by line", () => {
    const gated = gate({ why: "Customers need a file copy.", capabilities: [] });
    const later = { context: [], goals: ["Export invoices."], nonGoals: [], decisions: ["Factoree chose B, because C."], risks: [] };
    const earlier = parseDesignFile("# Design\n\n## Goals / Non-Goals\n\n- Goal: Export invoices.\n\n## Decisions\n\n- Factoree chose A, because B.\n");
    const design = parseDesignFile(renderChange({ ...gated.changes[0]!, design: later }, new Map(), earlier).files["design.md"] ?? "");
    expect(design.get("Decisions")).toEqual(["Factoree chose A, because B.", "Factoree chose B, because C."]);
    expect(design.get("Goals / Non-Goals")).toEqual(["Goal: Export invoices."]);
  });

  it("cuts a merged list to the limit again", () => {
    const gated = gate({ why: "Customers need a file copy.", capabilities: [] });
    const lines = (from: number) => Array.from({ length: 8 }, (_, index) => `Factoree chose ${String(from + index)}, because x.`);
    const earlier = parseDesignFile(`# Design\n\n## Decisions\n\n${lines(0).map((line) => `- ${line}`).join("\n")}\n`);
    const later = { context: [], goals: [], nonGoals: [], decisions: lines(100), risks: [] };
    const merged = parseDesignFile(renderChange({ ...gated.changes[0]!, design: later }, new Map(), earlier).files["design.md"] ?? "").get("Decisions") ?? [];
    expect(merged).toHaveLength(11);
    expect(merged.at(-1)).toBe("and 6 more");
  });
});
