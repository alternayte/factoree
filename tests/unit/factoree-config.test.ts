import { describe, expect, it } from "vitest";
import { parseFactoreeConfig } from "~/domain/products/factoree-config.js";
import { RunConfigurationError } from "~/domain/runs/run-configuration-error.js";

const complete = `
version: 1

identity:
  product: checkout-platform
  linear:
    teamKey: PAY

bootstrap:
  command: npm ci

verify:
  commands:
    - name: typecheck
      run: npm run typecheck
    - name: test
      run: npm test

preview:
  enabled: true
  command: npm run dev -- --host 0.0.0.0 --port 8080
  readyUrl: http://127.0.0.1:8080/health
  timeoutSeconds: 60

agents:
  implementer: opencode
  validator: claude
  reviewer: claude

repair:
  maxAttempts: 2

sandbox:
  allowedDomains:
    - registry.npmjs.org

context:
  backstage:
    enabled: true
  referenceRepositories:
    automaticDiscovery: true

secrets:
  require:
    - STRIPE_TEST_KEY
`;

const minimum =
  "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\n" +
  "verify:\n  commands:\n    - name: test\n      run: npm test\n";

describe("parseFactoreeConfig", () => {
  it("reads every documented key of SDD section 15", () => {
    const config = parseFactoreeConfig(complete);
    expect(config.version).toBe(1);
    expect(config.identity).toEqual({ product: "checkout-platform", linear: { teamKey: "PAY", projects: [] } });
    expect(config.secrets).toEqual({ require: ["STRIPE_TEST_KEY"] });
    expect(config.bootstrap).toEqual({ command: "npm ci", keyFiles: [], allowedDomains: [], systemPackages: [] });
    expect(config.verify.commands).toEqual([
      { name: "typecheck", run: "npm run typecheck" },
      { name: "test", run: "npm test" },
    ]);
    expect(config.preview).toEqual({
      enabled: true,
      command: "npm run dev -- --host 0.0.0.0 --port 8080",
      readyUrl: "http://127.0.0.1:8080/health",
      timeoutSeconds: 60,
    });
    expect(config.agents).toEqual({ implementer: "opencode", validator: "claude", reviewer: "claude" });
    expect(config.repair).toEqual({ maxAttempts: 2 });
    expect(config.sandbox).toEqual({ allowedDomains: ["registry.npmjs.org"] });
    expect(config.context.backstage.enabled).toBe(true);
    expect(config.context.referenceRepositories.automaticDiscovery).toBe(true);
  });

  it("accepts the minimum file", () => {
    const config = parseFactoreeConfig(minimum);
    expect(config.bootstrap).toBeNull();
    expect(config.preview).toBeNull();
    // docs/specs/claude-code-runner.md. The Product selects the runners, so a file needs no agents block.
    expect(config.agents).toBeUndefined();
    // DI-21.67. An absent value stays absent, so the Product repair budget applies.
    expect(config.repair.maxAttempts).toBeUndefined();
    expect(config.sandbox.allowedDomains).toEqual([]);
    expect(config.secrets).toEqual({ require: [] });
  });

  it("reads context.authority and refuses a glob that starts with ./ (issue 60)", () => {
    expect(parseFactoreeConfig(minimum).context.authority).toEqual([]);
    expect(parseFactoreeConfig(`${minimum}context:\n  authority: ["docs/design/**"]\n`).context.authority).toEqual(["docs/design/**"]);
    expect(() => parseFactoreeConfig(`${minimum}context:\n  authority: ["./docs/*.md"]\n`)).toThrow(/\.\//);
  });

  it("reads bootstrap.systemPackages and refuses anything but a Debian package name (docs/specs/system-packages.md)", () => {
    const withPackages = (list: string): string => minimum.replace("version: 1", `version: 1\nbootstrap:\n  command: npm ci\n  systemPackages: ${list}`);
    expect(parseFactoreeConfig(withPackages("[jq, libstdc++6, sqlite3]")).bootstrap?.systemPackages).toEqual(["jq", "libstdc++6", "sqlite3"]);
    for (const refused of ["[--allow-unauthenticated]", '["jq=1.6"]', "[./tool.deb]", "[Jq]", "[j]", '["jq sqlite3"]', "[sudo-]"]) {
      expect(() => parseFactoreeConfig(withPackages(refused)), refused).toThrow(/systemPackages/);
    }
    expect(() => parseFactoreeConfig(withPackages(`[${Array.from({ length: 51 }, (_, index) => `pkg${String(index)}`).join(", ")}]`))).toThrow(/systemPackages/);
  });

  it("rejects an unknown top-level key", () => {
    expect(() => parseFactoreeConfig(`${minimum}plugins: []\n`)).toThrow(RunConfigurationError);
  });

  it("names the offending key in the message", () => {
    expect(() => parseFactoreeConfig(`${minimum}plugins: []\n`)).toThrow(/plugins/);
  });

  it("rejects an unknown nested key", () => {
    const text = "version: 1\nverify:\n  commands:\n    - name: test\n      run: npm test\n      shell: bash\n";
    expect(() => parseFactoreeConfig(text)).toThrow(RunConfigurationError);
  });

  it("rejects an unsupported version", () => {
    expect(() => parseFactoreeConfig("version: 2\nverify:\n  commands:\n    - name: t\n      run: a\n")).toThrow(
      RunConfigurationError,
    );
  });

  it("rejects a duplicate command name", () => {
    const text =
      "version: 1\nidentity:\n  product: checkout-platform\n  linear:\n    teamKey: PAY\n" +
      "verify:\n  commands:\n    - name: test\n      run: a\n    - name: test\n      run: b\n";
    expect(() => parseFactoreeConfig(text)).toThrow(/duplicate/i);
  });

  it("rejects an empty verification command list", () => {
    expect(() => parseFactoreeConfig("version: 1\nverify:\n  commands: []\n")).toThrow(/at least one/i);
  });

  it("rejects text that is not YAML", () => {
    expect(() => parseFactoreeConfig("version: 1\n  bad: [\n")).toThrow(RunConfigurationError);
  });

  it("rejects a document that is not a mapping", () => {
    expect(() => parseFactoreeConfig("- 1\n- 2\n")).toThrow(RunConfigurationError);
  });

  it("rejects a domain that is not a host name", () => {
    const text = `${minimum}sandbox:\n  allowedDomains:\n    - https://x.test/\n`;
    expect(() => parseFactoreeConfig(text)).toThrow(RunConfigurationError);
  });

  it("accepts the conventional wildcard form", () => {
    const text = `${minimum}sandbox:\n  allowedDomains:\n    - "*.example.com"\n`;
    const config = parseFactoreeConfig(text);
    expect(config.sandbox.allowedDomains).toEqual(["*.example.com"]);
  });

  it("rejects a wildcard label with no dot, which no adapter gives a meaning to", () => {
    const text = `${minimum}sandbox:\n  allowedDomains:\n    - "*example.com"\n`;
    expect(() => parseFactoreeConfig(text)).toThrow(RunConfigurationError);
  });

  it("rejects a bare wildcard, which would allow every domain", () => {
    const text = `${minimum}sandbox:\n  allowedDomains:\n    - "*"\n`;
    expect(() => parseFactoreeConfig(text)).toThrow(RunConfigurationError);
  });

  it("parses the identity block and the requested secret names", () => {
    const config = parseFactoreeConfig(`
version: 1
identity:
  product: checkout-platform
  linear:
    teamKey: PAY
verify:
  commands:
    - name: test
      run: npm test
secrets:
  require:
    - STRIPE_TEST_KEY
`);

    expect(config.identity.product).toBe("checkout-platform");
    expect(config.identity.linear.teamKey).toBe("PAY");
    expect(config.secrets.require).toEqual(["STRIPE_TEST_KEY"]);
  });

  it("fails, and names the key, when the file sets an autonomy level", () => {
    expect(() =>
      parseFactoreeConfig(`
version: 1
identity:
  product: checkout-platform
  linear:
    teamKey: PAY
verify:
  commands:
    - name: test
      run: npm test
policy:
  defaultAutonomy: L4
`),
    ).toThrowError(/policy/);
  });

  it("fails when the file supplies a secret value", () => {
    expect(() =>
      parseFactoreeConfig(`
version: 1
identity:
  product: checkout-platform
  linear:
    teamKey: PAY
verify:
  commands:
    - name: test
      run: npm test
secrets:
  values:
    STRIPE_TEST_KEY: sk_live_abc
`),
    ).toThrowError(/secrets.values/);
  });

  // docs/specs/check-file-policy.md. The repository never loosens the policy of the product.
  it("fails when the file sets the check-file policy", () => {
    expect(() =>
      parseFactoreeConfig(`
version: 1
identity:
  product: checkout-platform
  linear:
    teamKey: PAY
verify:
  commands:
    - name: test
      run: npm test
checkFilePolicy: allow
`),
    ).toThrowError(/checkFilePolicy/);
  });

  describe("browser limits and the ready selector (issue #44, DI-21.68, DI-21.69)", () => {
    it("takes 30 s per step and 3 min per scenario when the file sets no validation block", () => {
      expect(parseFactoreeConfig(minimum).validation.browser).toEqual({ stepTimeoutSeconds: 30, scenarioTimeoutSeconds: 180 });
    });

    it("reads a raised limit, and keeps the default of the other one", () => {
      const config = parseFactoreeConfig(`${minimum}validation:\n  browser:\n    stepTimeoutSeconds: 90\n`);
      expect(config.validation.browser).toEqual({ stepTimeoutSeconds: 90, scenarioTimeoutSeconds: 180 });
    });

    it.each([
      ["stepTimeoutSeconds", 4],
      ["stepTimeoutSeconds", 301],
      ["scenarioTimeoutSeconds", 29],
      ["scenarioTimeoutSeconds", 1801],
    ])("rejects %s: %i, which is outside its bounds", (key, value) => {
      expect(() => parseFactoreeConfig(`${minimum}validation:\n  browser:\n    ${key}: ${value}\n`)).toThrow(
        new RegExp(`validation.browser.${key}`),
      );
    });

    it("rejects an unknown key in validation.browser", () => {
      expect(() => parseFactoreeConfig(`${minimum}validation:\n  browser:\n    stepTimeout: 30\n`)).toThrow(/stepTimeout/);
    });

    it("reads preview.readySelector", () => {
      const config = parseFactoreeConfig(
        complete.replace("  timeoutSeconds: 60\n", '  timeoutSeconds: 60\n  readySelector: "[data-ready]"\n'),
      );
      expect(config.preview?.readySelector).toBe("[data-ready]");
    });
  });
});
