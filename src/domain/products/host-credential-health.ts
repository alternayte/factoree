import type { Logger } from "~/telemetry/logger.js";
import { hostCredentialSecretName, type HostCredential } from "./host-credentials.js";
import type { SecretStore } from "./secret-store.js";

/**
 * docs/specs/host-credential-health.md. What one test of a host credential says. `refused` is a clear
 * refusal of the secret, and only that blocks a save or warns. `undecided` is a network fault or an
 * answer that says nothing about the secret, so it changes no earlier refusal.
 */
export const HOST_CREDENTIAL_TEST_RESULTS = ["accepted", "refused", "undecided"] as const;
export type HostCredentialTestResult = (typeof HOST_CREDENTIAL_TEST_RESULTS)[number];

export interface HostCredentialTest {
  result: HostCredentialTestResult;
  /** What the host answered, for a person. It never holds the secret. */
  answer: string;
}

/** The last test of one stored credential. */
export interface HostCredentialTestState extends HostCredentialTest {
  testedAt: Date;
  /** The first refusal since the credential last worked, or null while the host does not refuse it. */
  refusedAt: Date | null;
}

/** A failed registry login. `refused` says that the registry refused the login itself. */
export class HostCredentialTestError extends Error {
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message);
    this.name = "HostCredentialTestError";
  }
}

/** DI-21.586. Six hours, so a refused login reaches a registry that locks accounts only 4 times a day. */
export const HOST_CREDENTIAL_TEST_INTERVAL = "6 hours" as const;
const TESTS_AT_ONCE = 5;

/** The state after one test. An undecided test keeps the refusal it cannot disprove. */
export const testStateOf = (previous: HostCredentialTestState | null, test: HostCredentialTest, now: Date): HostCredentialTestState => ({
  result: test.result,
  // The page puts the answer inside a sentence.
  answer: test.answer.replace(/\.$/, ""),
  testedAt: now,
  refusedAt: test.result === "accepted" ? null : test.result === "refused" ? (previous?.refusedAt ?? now) : (previous?.refusedAt ?? null),
});

const GITHUB_NPM_HOST = "npm.pkg.github.com";

/**
 * DI-21.584. False when a 401 can have nothing to do with the secret: Factoree knows no path of the host
 * that needs the login, and with no path prefix it asks for `/`, which a host can keep closed to everyone.
 */
export const hostCredentialTestDecides = (credential: Pick<HostCredential, "host" | "pathPrefix">): boolean =>
  credential.host === GITHUB_NPM_HOST || !["", "/", null].includes(credential.pathPrefix);

/**
 * DI-21.584. The path of the test request. GitHub Packages answers 401 to a refused token only on a
 * path that serves packages: `GET /<org>/` gives 405 on NuGet, and the NuGet service index gives 200
 * to any token. Every other host gets the path prefix itself.
 */
export const hostCredentialTestPath = (credential: Pick<HostCredential, "host" | "pathPrefix">): string => {
  const prefix = credential.pathPrefix === null || credential.pathPrefix === "" ? "/" : credential.pathPrefix;
  // It answers 401 only for a package that exists, and 404 to any token on a bare scope such as `/@acme/`.
  if (credential.host === GITHUB_NPM_HOST) return "/@github%2fcatalyst";
  // Without an owner in the prefix, no path of these hosts tells a refused token from a good one.
  if (prefix === "/") return prefix;
  const base = prefix.endsWith("/") ? prefix : `${prefix}/`;
  if (credential.host === "nuget.pkg.github.com") return `${base}query?q=factoree&take=1`;
  if (credential.host === "maven.pkg.github.com") return `${base}factoree/credential/test/maven-metadata.xml`;
  if (credential.host === "rubygems.pkg.github.com") return `${base}specs.4.8.gz`;
  return prefix;
};

/** One stored credential with its row id. A save replaces the row, so a late write to an old id changes nothing. */
export interface TestableHostCredential {
  id: string;
  tenantId: string;
  productId: string;
  credential: HostCredential;
  state: HostCredentialTestState | null;
}

export interface RefusedHostCredential {
  tenantId: string;
  linearWorkspaceId: string;
  productId: string;
  productName: string;
  kind: string;
  host: string;
  state: HostCredentialTestState;
}

export interface HostCredentialHealthStore {
  /** The last test of each credential of a product, by host. An untested one is absent. */
  states(tenantId: string, productId: string): Promise<Map<string, HostCredentialTestState>>;
  /** Every `registry` and `header` credential of the install. */
  testable(): Promise<TestableHostCredential[]>;
  record(id: string, state: HostCredentialTestState): Promise<void>;
  /** The refused credentials and the time of the last test. Null tenants means the whole install. */
  health(tenantIds: readonly string[] | null): Promise<{ lastTestAt: Date | null; refused: RefusedHostCredential[] }>;
}

export interface HostCredentialTester {
  header(credential: HostCredential, secret: string): Promise<HostCredentialTest>;
  registry(credential: HostCredential, secret: string): Promise<HostCredentialTest>;
}

export interface HostCredentialTestPassDependencies {
  store: Pick<HostCredentialHealthStore, "testable" | "record">;
  secrets: Pick<SecretStore, "get">;
  tester: HostCredentialTester;
  logger: Logger;
  now?: () => Date;
}

export interface HostCredentialTestPassResult {
  accepted: number;
  refused: number;
  undecided: number;
}

/**
 * docs/specs/host-credential-health.md. One pass of the `host-credential-test` schedule. It tests every
 * credential that holds a secret. A fault of one credential leaves the others.
 */
export const runHostCredentialTests = async (dependencies: HostCredentialTestPassDependencies): Promise<HostCredentialTestPassResult> => {
  const counts: HostCredentialTestPassResult = { accepted: 0, refused: 0, undecided: 0 };
  const queue = await dependencies.store.testable();
  const testNext = async (): Promise<void> => {
    for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
      const { credential } = entry;
      const fields = { step: "host_credential_test", tenant_id: entry.tenantId, product_id: entry.productId, host: credential.host };
      try {
        const secret = await dependencies.secrets.get(entry.tenantId, entry.productId, hostCredentialSecretName(credential.host));
        if (secret === null || secret === "") continue;
        const test = credential.kind === "registry" ? await dependencies.tester.registry(credential, secret) : await dependencies.tester.header(credential, secret);
        await dependencies.store.record(entry.id, testStateOf(entry.state, test, dependencies.now?.() ?? new Date()));
        counts[test.result] += 1;
        if (test.result === "refused") dependencies.logger.warn("a host refused its host credential", { ...fields, answer: test.answer });
      } catch (error) {
        dependencies.logger.warn("a host credential was not tested", { ...fields, error: String(error).slice(0, 300) });
      }
    }
  };
  await Promise.all(Array.from({ length: TESTS_AT_ONCE }, testNext));
  return counts;
};
