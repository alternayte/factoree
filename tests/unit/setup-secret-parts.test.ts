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
});
