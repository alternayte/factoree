import { describe, expect, it } from "vitest";
import { failPartsWithSecrets, type SetupPartResult } from "~/domain/setup/setup-report.js";

/** docs/specs/secret-in-patch.md, DI-21.287. A setup hit fails the one part that holds it. */
describe("failPartsWithSecrets", () => {
  const config = [
    "version: 1",
    "verify:",
    "  commands:",
    "    - name: unit",
    "      run: npm test",
    "    - name: e2e",
    "      run: API_KEY=xyz npm run e2e",
    "accounts:",
    "  - name: admin",
    "    password: one",
    "  - name: viewer",
    "    password: two",
    "",
  ].join("\n");
  const parts: SetupPartResult[] = [
    { kind: "verify", name: "unit", passed: true, reason: null },
    { kind: "verify", name: "e2e", passed: true, reason: null },
    { kind: "account", name: "admin", passed: true, reason: null },
    { kind: "account", name: "viewer", passed: true, reason: null },
    { kind: "services", name: "services", passed: true, reason: null },
  ];

  it("fails only the verify command and the account whose item holds the line", () => {
    const failed = failPartsWithSecrets(
      parts,
      [
        { file: ".factoree/config.yaml", line: 7, description: "line 7: the secret API_KEY" },
        { file: ".factoree/config.yaml", line: 12, description: "line 12: the secret VIEWER_PASSWORD" },
      ],
      config,
    );
    expect(failed.filter((part) => !part.passed).map((part) => `${part.kind}:${part.name}`)).toEqual(["verify:e2e", "account:viewer"]);
  });

  it("fails the services for a hit in another .factoree file", () => {
    const failed = failPartsWithSecrets(parts, [{ file: ".factoree/compose.yaml", line: 3, description: "line 3" }], config);
    expect(failed.filter((part) => !part.passed).map((part) => part.kind)).toEqual(["services"]);
  });

  it("fails only the coverage command, the test report and the probe whose text holds the line (docs/specs/proof-without-a-page.md)", () => {
    const withProbes = [
      "version: 1",
      "verify:",
      "  commands:",
      "    - name: unit",
      "      run: npm test",
      "  coverage:",
      "    run: TOKEN=xyz npm run coverage",
      "    report: coverage/lcov.info",
      "  testReport:",
      "    run: TOKEN=xyz npm test",
      "    report: junit.xml",
      "probes:",
      "  db:",
      "    run: PGPASSWORD=xyz psql",
      "    description: SQL.",
      "  cache:",
      "    run: redis-cli",
      "    description: Redis.",
      "",
    ].join("\n");
    const failed = failPartsWithSecrets(
      [
        { kind: "verify", name: "unit", passed: true, reason: null },
        { kind: "coverage", name: "coverage", passed: true, reason: null },
        { kind: "test-report", name: "test-report", passed: true, reason: null },
        { kind: "probe", name: "db", passed: true, reason: null },
        { kind: "probe", name: "cache", passed: true, reason: null },
      ],
      [
        { file: ".factoree/config.yaml", line: 7, description: "line 7: the secret TOKEN" },
        { file: ".factoree/config.yaml", line: 10, description: "line 10: the secret TOKEN" },
        { file: ".factoree/config.yaml", line: 14, description: "line 14: the secret PGPASSWORD" },
      ],
      withProbes,
    );
    expect(failed.filter((part) => !part.passed).map((part) => `${part.kind}:${part.name}`)).toEqual(["coverage:coverage", "test-report:test-report", "probe:db"]);
  });
});
