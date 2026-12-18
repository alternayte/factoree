import { describe, expect, it } from "vitest";
import { gateSpecChanges, mergeDeltaFiles, parseDeltaFile, renderChange, type SpecChangeProposal } from "~/domain/openspec/spec-change.js";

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
