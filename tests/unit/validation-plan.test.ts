import { describe, expect, it } from "vitest";
import type { ValidationContract } from "~/domain/validation/validation-contract.js";
import {
  checkSelectorCorrection,
  parseValidationPlan,
  planKindForMethod,
  selectsByClass,
  ValidationPlanInvalidError,
  type BrowserPlanEntry,
} from "~/domain/validation/validation-plan.js";
import {
  summarizeUserValidation,
  type AssertionOutcome,
} from "~/domain/validation/validation-result.js";

const contract: ValidationContract = {
  version: 1,
  runId: "run-1",
  workItem: "ENG-143",
  goal: "Let an editor rename a project.",
  assertions: [
    {
      id: "VAL-UI-001",
      requirement: "AC-1",
      statement: "The new name stays visible after reload.",
      method: "browser",
      evidence: ["screenshot", "assertion-log"],
      preconditions: [],
    },
    {
      id: "VAL-API-001",
      requirement: "AC-2",
      statement: "PATCH /projects/{id} returns 403.",
      method: "http",
      evidence: ["request-response"],
      preconditions: [],
    },
    {
      id: "VAL-MAN-001",
      requirement: "AC-3",
      statement: "A designer confirms the spacing.",
      method: "manual",
      evidence: ["human-confirmation"],
      preconditions: [],
    },
  ],
};

const validBrowserSteps = [
  { action: "goto" as const, path: "/projects/1" },
  { action: "fill" as const, selector: "#name", value: "Renamed" },
  { action: "click" as const, selector: "#save" },
  { action: "reload" as const },
  { action: "expectText" as const, selector: "#name", text: "Renamed" },
  { action: "screenshot" as const, name: "after-reload" },
];

const validHttpRequest = {
  method: "PATCH" as const,
  path: "/projects/1",
  headers: {},
  body: "{}",
  expectStatus: 403,
  expectBodyContains: null,
};

describe("planKindForMethod", () => {
  it("maps each frozen method to its plan entry kind", () => {
    expect(planKindForMethod("http")).toBe("http");
    expect(planKindForMethod("browser")).toBe("browser");
    expect(planKindForMethod("command")).toBe("command");
    expect(planKindForMethod("test")).toBe("command");
    expect(planKindForMethod("code_review")).toBeNull();
    expect(planKindForMethod("manual")).toBeNull();
  });
});

describe("parseValidationPlan", () => {
  it("accepts a plan that covers the automated assertions", () => {
    const plan = parseValidationPlan(
      JSON.stringify({
        version: 1,
        entries: [
          { assertionId: "VAL-UI-001", kind: "browser", steps: validBrowserSteps },
          { assertionId: "VAL-API-001", kind: "http", request: validHttpRequest },
        ],
      }),
      contract,
    );

    expect(plan.entries).toHaveLength(2);
    expect(plan.version).toBe(1);
  });

  // docs/specs/pr-review-merge-and-deploy.md, D1. A bring-current check replays the stored plan, which
  // is the parsed plan as JSON. The parser must take its own output and give the same plan.
  it("takes a parsed plan stored as JSON and gives the same plan", () => {
    const plan = parseValidationPlan(
      JSON.stringify({
        version: 1,
        entries: [
          { assertionId: "VAL-UI-001", kind: "browser", steps: validBrowserSteps },
          { assertionId: "VAL-API-001", kind: "http", request: validHttpRequest },
        ],
      }),
      contract,
    );
    expect(parseValidationPlan(JSON.stringify(plan), contract)).toEqual(plan);
  });

  // docs/specs/check-faults.md. A sequenced http entry: the last request is the check, and a stored
  // plan parses again to the same plan.
  it("takes an http entry with setup requests and a poll, and parses its stored form again", () => {
    const setup = { ...validHttpRequest, method: "POST" as const, path: "/projects", expectStatus: 201 };
    const plan = parseValidationPlan(
      JSON.stringify({
        version: 1,
        entries: [
          { assertionId: "VAL-UI-001", kind: "browser", steps: validBrowserSteps },
          { assertionId: "VAL-API-001", kind: "http", requests: [setup, validHttpRequest], poll: { timeoutSeconds: 30, intervalSeconds: 2 } },
        ],
      }),
      contract,
    );
    expect(plan.entries[1]).toEqual({ assertionId: "VAL-API-001", kind: "http", request: validHttpRequest, setup: [setup], poll: { timeoutSeconds: 30, intervalSeconds: 2 } });
    expect(parseValidationPlan(JSON.stringify(plan), contract)).toEqual(plan);
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            { assertionId: "VAL-UI-001", kind: "browser", steps: validBrowserSteps },
            { assertionId: "VAL-API-001", kind: "http", requests: [{ ...setup, path: "//evil.example/x" }, validHttpRequest] },
          ],
        }),
        contract,
      ),
    ).toThrow(ValidationPlanInvalidError);
  });

  it("rejects text that is not JSON (rule 1)", () => {
    expect(() => parseValidationPlan("not json", contract)).toThrow(ValidationPlanInvalidError);
  });

  it("rejects a document that fails the strict schema, for example a wrong version (rule 2)", () => {
    expect(() =>
      parseValidationPlan(JSON.stringify({ version: 2, entries: [] }), contract),
    ).toThrow(ValidationPlanInvalidError);
  });

  it("rejects an unknown key (rule 2)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-UI-001",
              kind: "browser",
              steps: validBrowserSteps,
              comment: "hi",
            },
          ],
        }),
        contract,
      ),
    ).toThrow(ValidationPlanInvalidError);
  });

  it("rejects a plan entry for an unknown assertion (rule 3)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-UI-999",
              kind: "browser",
              steps: [
                { action: "goto", path: "/" },
                { action: "expectVisible", selector: "#x" },
              ],
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-999/);
  });

  it("rejects a duplicate assertion identifier (rule 4)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            { assertionId: "VAL-API-001", kind: "http", request: validHttpRequest },
            { assertionId: "VAL-API-001", kind: "http", request: validHttpRequest },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-API-001/);
  });

  it("rejects an entry whose kind contradicts the frozen method (rule 5)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [{ assertionId: "VAL-UI-001", kind: "http", request: validHttpRequest }],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-001/);
  });

  it("rejects an entry for a manual assertion (rule 6)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-MAN-001",
              kind: "command",
              command: { run: "echo hi", expectExitCode: 0 },
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-MAN-001/);
  });

  it("rejects a browser scenario that asserts nothing (rule 7)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-UI-001",
              kind: "browser",
              steps: [
                { action: "goto", path: "/projects/1" },
                { action: "click", selector: "#save" },
              ],
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-001/);
  });

  it("rejects a browser entry with no steps (rule 7)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [{ assertionId: "VAL-UI-001", kind: "browser", steps: [] }],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-001/);
  });

  it("rejects a browser entry with no goto step (rule 8)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-UI-001",
              kind: "browser",
              steps: [{ action: "expectVisible", selector: "#x" }],
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-001/);
  });

  it("rejects a browser entry whose first step is not goto (rule 8)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-UI-001",
              kind: "browser",
              steps: [
                { action: "expectVisible", selector: "#x" },
                { action: "goto", path: "/" },
              ],
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-UI-001/);
  });

  describe("network control steps (browser-network-control.md)", () => {
    const browserPlan = (steps: unknown[]): string =>
      JSON.stringify({ version: 1, entries: [{ assertionId: "VAL-UI-001", kind: "browser", steps }] });
    const reasonsOf = (steps: unknown[]): string[] => {
      try {
        parseValidationPlan(browserPlan(steps), contract);
      } catch (error) {
        if (error instanceof ValidationPlanInvalidError) return error.reasons;
        throw error;
      }
      return [];
    };

    it("accepts a checked hold, a release and a failed request on any host", () => {
      expect(
        reasonsOf([
          { action: "holdRequest", url: "**/graphql" },
          { action: "failRequest", url: "https://api.example.com/v1/**", status: 500 },
          { action: "failRequest", url: "**/api/other", status: "network" },
          { action: "goto", path: "/configs" },
          { action: "expectText", selector: "main", text: "Loading configs..." },
          { action: "screenshot", name: "loading" },
          { action: "releaseRequests" },
          { action: "expectVisible", selector: "table" },
        ]),
      ).toEqual([]);
    });

    it("accepts expectHidden only after a check of what the same page shows", () => {
      const shown = { action: "expectVisible", selector: "table" };
      const gone = { action: "expectHidden", selector: "text=Sort by name" };
      expect(reasonsOf([{ action: "goto", path: "/" }, shown, gone])).toEqual([]);
      const reasons = reasonsOf([{ action: "goto", path: "/" }, shown, { action: "reload" }, gone]);
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).toContain("holds expectHidden at step 4");
    });

    it("rejects a hold that no check follows before its release", () => {
      const reasons = reasonsOf([
        { action: "goto", path: "/" },
        { action: "holdRequest", url: "**/api/configs" },
        { action: "click", selector: "#load" },
        { action: "releaseRequests" },
        { action: "expectVisible", selector: "table" },
      ]);
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).toMatch(/holds "\*\*\/api\/configs" at step 2, but no expectText/);
    });

    it("rejects a hold that no check follows before the scenario ends", () => {
      const reasons = reasonsOf([
        { action: "goto", path: "/" },
        { action: "expectVisible", selector: "table" },
        { action: "holdRequest", url: "**/api/configs" },
      ]);
      expect(reasons.some((reason) => reason.includes("A hold that checks nothing proves nothing."))).toBe(true);
    });

    it.each(["^https://api\\.example\\.com/.*$", "/api/(configs|users)/", ".*graphql", "/api/configs"])(
      "rejects the request pattern %s, which is no URL glob",
      (url) => {
        const reasons = reasonsOf([
          { action: "goto", path: "/" },
          { action: "failRequest", url, status: 500 },
          { action: "expectVisible", selector: "#error" },
        ]);
        expect(reasons).toHaveLength(1);
        expect(reasons[0]).toContain(`failRequest url "${url}"`);
      },
    );

    it("rejects a failRequest status that is no HTTP error", () => {
      expect(
        reasonsOf([
          { action: "goto", path: "/" },
          { action: "failRequest", url: "**/api", status: 200 },
          { action: "expectVisible", selector: "#error" },
        ])[0],
      ).toMatch(/plan schema/);
    });
  });

  it("rejects an http entry whose path does not begin with a slash (rule 9)", () => {
    expect(() =>
      parseValidationPlan(
        JSON.stringify({
          version: 1,
          entries: [
            {
              assertionId: "VAL-API-001",
              kind: "http",
              request: { ...validHttpRequest, path: "projects/1" },
            },
          ],
        }),
        contract,
      ),
    ).toThrow(/VAL-API-001/);
  });

  it.each(["//example.com", "///example.com", "/\\example.com", "\\/example.com"])(
    "rejects an http entry whose path %s can leave the preview origin",
    (path) => {
      expect(() =>
        parseValidationPlan(
          JSON.stringify({
            version: 1,
            entries: [
              {
                assertionId: "VAL-API-001",
                kind: "http",
                request: { ...validHttpRequest, path },
              },
            ],
          }),
          contract,
        ),
      ).toThrow(ValidationPlanInvalidError);
    },
  );

  it.each(["//example.com", "///example.com", "/\\example.com", "\\/example.com"])(
    "rejects a browser goto path %s that can leave the preview origin",
    (path) => {
      expect(() =>
        parseValidationPlan(
          JSON.stringify({
            version: 1,
            entries: [
              {
                assertionId: "VAL-UI-001",
                kind: "browser",
                steps: [{ action: "goto", path }, ...validBrowserSteps.slice(1)],
              },
            ],
          }),
          contract,
        ),
      ).toThrow(ValidationPlanInvalidError);
    },
  );

  it.each(["/\t/example.com", "/\n/example.com", "/\r/example.com"])(
    // The WHATWG URL parser strips an ASCII tab, a line feed, and a carriage return from
    // anywhere in the input before it parses the input, so %j resolves to a foreign origin at
    // execution even though neither character sits at path[1]. The parser must reject the plan
    // at freeze time, before a whole Run is spent to reach the same refusal at execution.
    "rejects an http entry whose path %j can leave the preview origin",
    (path) => {
      expect(() =>
        parseValidationPlan(
          JSON.stringify({
            version: 1,
            entries: [
              {
                assertionId: "VAL-API-001",
                kind: "http",
                request: { ...validHttpRequest, path },
              },
            ],
          }),
          contract,
        ),
      ).toThrow(ValidationPlanInvalidError);
    },
  );

  it.each(["/\t/example.com", "/\n/example.com", "/\r/example.com"])(
    "rejects a browser goto path %j that can leave the preview origin",
    (path) => {
      expect(() =>
        parseValidationPlan(
          JSON.stringify({
            version: 1,
            entries: [
              {
                assertionId: "VAL-UI-001",
                kind: "browser",
                steps: [{ action: "goto", path }, ...validBrowserSteps.slice(1)],
              },
            ],
          }),
          contract,
        ),
      ).toThrow(ValidationPlanInvalidError);
    },
  );

  it("accepts a bare slash as an http path and as a goto path", () => {
    const plan = parseValidationPlan(
      JSON.stringify({
        version: 1,
        entries: [
          {
            assertionId: "VAL-UI-001",
            kind: "browser",
            steps: [{ action: "goto", path: "/" }, ...validBrowserSteps.slice(1)],
          },
          {
            assertionId: "VAL-API-001",
            kind: "http",
            request: { ...validHttpRequest, path: "/" },
          },
        ],
      }),
      contract,
    );

    expect(plan.entries).toHaveLength(2);
  });

  it("does not require every assertion to have an entry (rule 10)", () => {
    const plan = parseValidationPlan(
      JSON.stringify({
        version: 1,
        entries: [{ assertionId: "VAL-API-001", kind: "http", request: validHttpRequest }],
      }),
      contract,
    );

    expect(plan.entries).toHaveLength(1);
  });
});

describe("styling-class selectors (docs/specs/by-eye-criteria-and-selector-recheck.md)", () => {
  const browserPlan = (selector: string): string =>
    JSON.stringify({
      version: 1,
      entries: [
        {
          assertionId: "VAL-UI-001",
          kind: "browser",
          steps: [
            { action: "goto", path: "/" },
            { action: "expectVisible", selector },
          ],
        },
      ],
    });

  it("rejects a class selector, so the plan goes to the correction round (issue #42)", () => {
    let error: unknown;
    try {
      parseValidationPlan(browserPlan('li[data-state="processed"] span.rounded-full.bg-state-processed-soft'), contract);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ValidationPlanInvalidError);
    expect((error as ValidationPlanInvalidError).reasons).toEqual([
      expect.stringContaining('selects `li[data-state="processed"] span.rounded-full.bg-state-processed-soft` at step 2 by a styling class'),
    ]);
  });

  it("finds a class in CSS, a class attribute and an XPath, and none in text, role, test id or attribute values", () => {
    for (const selector of [
      "span.rounded-full",
      ".badge",
      '[class*="badge"]',
      "div[ class ~= x]",
      "css=ol .text-xs",
      "header >> .logo",
      'xpath=//span[@class="x"]',
      "div:has(.badge)",
    ]) {
      expect(selectsByClass(selector), selector).toBe(true);
    }
    for (const selector of [
      'role=button[name="Save.v2"]',
      "text=Order saved.",
      '[data-testid="timeline"]',
      'a[href="events.html"]',
      "a[href=events.html]",
      'button:has-text("v1.2")',
      "#save",
      'internal:label="E.mail"',
      "data-testid=a.b",
      'header >> text="Mr. Smith"',
      "li:nth-child(2) > span",
    ]) {
      expect(selectsByClass(selector), selector).toBe(false);
    }
  });
});

describe("checkSelectorCorrection (docs/specs/by-eye-criteria-and-selector-recheck.md)", () => {
  const original: BrowserPlanEntry = {
    assertionId: "VAL-UI-003",
    kind: "browser",
    steps: [
      { action: "goto", path: "/events" },
      { action: "expectText", selector: 'header a[href="events"]', text: "Events" },
    ],
  };
  const corrected = (steps: unknown[]): unknown => ({ ...original, steps });

  it("accepts a change of selectors only", () => {
    const result = checkSelectorCorrection(
      original,
      corrected([original.steps[0], { action: "expectText", selector: 'role=link[name="Events"]', text: "Events" }]),
    );
    expect("entry" in result && result.entry.steps[1]).toEqual({ action: "expectText", selector: 'role=link[name="Events"]', text: "Events" });
  });

  it("rejects a corrected entry that also changes an expectText value", () => {
    const result = checkSelectorCorrection(
      original,
      corrected([original.steps[0], { action: "expectText", selector: 'role=link[name="Events"]', text: "Event" }]),
    );
    expect(result).toEqual({ problem: "the corrected entry changes more than its selector fields" });
  });

  it("rejects a dropped step, an unchanged entry and a new class selector", () => {
    expect(checkSelectorCorrection(original, corrected([original.steps[0]]))).toEqual({
      problem: "the corrected entry changes more than its selector fields",
    });
    expect(checkSelectorCorrection(original, original)).toEqual({ problem: "the corrected entry changes no selector" });
    const classed = checkSelectorCorrection(
      original,
      corrected([original.steps[0], { action: "expectText", selector: "header a.nav-link", text: "Events" }]),
    );
    expect("problem" in classed && classed.problem).toContain("by a styling class");
  });
});

describe("summarizeUserValidation", () => {
  const pass = (assertionId: string): AssertionOutcome => ({
    assertionId,
    method: "http",
    result: "PASS",
    reason: `${assertionId} passed.`,
    artifacts: [],
  });

  const manual = (assertionId: string): AssertionOutcome => ({
    assertionId,
    method: "manual",
    result: "MANUAL_REQUIRED",
    reason: `${assertionId} needs a human.`,
    artifacts: [],
  });

  const fail = (assertionId: string): AssertionOutcome => ({
    assertionId,
    method: "http",
    result: "FAIL",
    reason: `${assertionId} failed.`,
    artifacts: [],
  });

  it("passes only when every assertion is PASS", () => {
    expect(summarizeUserValidation([pass("A"), pass("B")]).passed).toBe(true);
    expect(summarizeUserValidation([pass("A"), manual("B")]).passed).toBe(false);
    expect(summarizeUserValidation([]).passed).toBe(false);
  });

  it("lists the failing assertions in failures", () => {
    const outcome = summarizeUserValidation([pass("A"), fail("B"), manual("C")]);
    expect(outcome.failures).toHaveLength(2);
    expect(outcome.failures.some((line) => line.includes("B"))).toBe(true);
    expect(outcome.failures.some((line) => line.includes("C"))).toBe(true);
  });

  it("produces a readable summary", () => {
    const outcome = summarizeUserValidation([pass("A")]);
    expect(outcome.summary.length).toBeGreaterThan(0);
  });
});

describe("the verify environment rule (GitHub issue 93, DI-21.192)", () => {
  const commandContract: ValidationContract = {
    ...contract,
    assertions: [
      { id: "VAL-TEST-001", requirement: "AC-1", statement: "Due dates are kept.", method: "test", evidence: ["test-report"], preconditions: [] },
    ],
  };
  const verify = [
    { name: "build", run: "dotnet build" },
    { name: "test", run: 'APP_TESTS_SQLSERVER=off dotnet test --filter "Area!=InternalDb" -- xUnit.ParallelizeTestCollections=false' },
  ];
  const planWith = (run: string): string =>
    JSON.stringify({ version: 1, entries: [{ assertionId: "VAL-TEST-001", kind: "command", command: { run, expectExitCode: 0 } }] });
  const reasonsOf = (run: string): string[] => {
    try {
      parseValidationPlan(planWith(run), commandContract, [], undefined, verify);
      return [];
    } catch (error) {
      if (error instanceof ValidationPlanInvalidError) return error.reasons;
      throw error;
    }
  };

  it("rejects a test tool run without the variables of the verify command that runs it", () => {
    const reasons = reasonsOf('cd /repo && dotnet build && dotnet test tests/App.Tests --filter "FullyQualifiedName~ActionExecutorTests"');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain('runs "dotnet test" without APP_TESTS_SQLSERVER=off, which the verify command "test" sets');
  });

  it("takes the variable before the command, through export or through env", () => {
    expect(reasonsOf('APP_TESTS_SQLSERVER=off dotnet test --filter "(Area!=InternalDb)&FullyQualifiedName~ActionExecutorDueDateTests"')).toEqual([]);
    expect(reasonsOf("export APP_TESTS_SQLSERVER=off; dotnet test tests/App.Tests")).toEqual([]);
    expect(reasonsOf("env APP_TESTS_SQLSERVER=off dotnet test")).toEqual([]);
  });

  it("leaves a command of another tool, and a quoted mention, alone", () => {
    expect(reasonsOf("dotnet build && dotnet csharpier check .")).toEqual([]);
    expect(reasonsOf("grep -F 'dotnet test' README.md")).toEqual([]);
  });

  it("rejects a variable set to another value", () => {
    expect(reasonsOf("APP_TESTS_SQLSERVER=on dotnet test")).toHaveLength(1);
  });
});
