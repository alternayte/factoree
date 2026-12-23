import { HOST_CREDENTIAL_KINDS, hostCredentialSecretName, type HostCredential, type HostCredentialKind, type HostCredentialStore } from "~/domain/products/host-credentials.js";
import {
  HOST_CREDENTIAL_TEST_RESULTS,
  type HostCredentialHealthStore,
  type HostCredentialTestResult,
  type HostCredentialTestState,
  type RefusedHostCredential,
  type TestableHostCredential,
} from "~/domain/products/host-credential-health.js";
import type { HostCredential as HostCredentialRow } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";

const kindOf = (value: string): HostCredentialKind =>
  (HOST_CREDENTIAL_KINDS as readonly string[]).includes(value) ? (value as HostCredentialKind) : "header";

const credentialOf = (row: HostCredentialRow): HostCredential => ({
  kind: kindOf(row.kind),
  host: row.host,
  username: row.username,
  headerName: row.headerName,
  pathPrefix: row.pathPrefix,
  realmHost: row.realmHost,
  realmPath: row.realmPath,
  redirectHosts: row.redirectHosts,
  repositories: row.repositories,
  githubInstallationId: row.githubInstallationId,
});

const stateOf = (row: Pick<HostCredentialRow, "testResult" | "testAnswer" | "testedAt" | "refusedAt">): HostCredentialTestState | null =>
  row.testedAt === null || !(HOST_CREDENTIAL_TEST_RESULTS as readonly (string | null)[]).includes(row.testResult)
    ? null
    : { result: row.testResult as HostCredentialTestResult, answer: row.testAnswer ?? "", testedAt: row.testedAt, refusedAt: row.refusedAt };

const stateColumns = (state: HostCredentialTestState | undefined) => ({
  testResult: state?.result ?? null,
  testAnswer: state?.answer.slice(0, 500) ?? null,
  testedAt: state?.testedAt ?? null,
  refusedAt: state?.refusedAt ?? null,
});

/**
 * docs/specs/host-credentials.md. The host credentials of each product, in the order the operator set.
 * docs/specs/host-credential-health.md. Each row holds the last test of its credential.
 */
export class PrismaHostCredentialStore implements HostCredentialStore, HostCredentialHealthStore {
  constructor(private readonly prisma: FactoreePrismaClient) {}

  async list(tenantId: string, productId: string): Promise<HostCredential[]> {
    const rows = await this.prisma.hostCredential.findMany({ where: { tenantId, productId }, orderBy: { position: "asc" } });
    return rows.map(credentialOf);
  }

  async replace(
    tenantId: string,
    productId: string,
    credentials: readonly HostCredential[],
    tests: ReadonlyMap<string, HostCredentialTestState>,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.hostCredential.deleteMany({ where: { tenantId, productId } }),
      this.prisma.hostCredential.createMany({
        data: credentials.map((credential, position) => ({
          tenantId,
          productId,
          position,
          kind: credential.kind,
          host: credential.host,
          username: credential.username,
          headerName: credential.headerName,
          pathPrefix: credential.pathPrefix,
          realmHost: credential.realmHost,
          realmPath: credential.realmPath,
          redirectHosts: credential.redirectHosts,
          repositories: credential.repositories,
          githubInstallationId: credential.githubInstallationId,
          secretName: credential.kind === "github" ? null : hostCredentialSecretName(credential.host),
          ...stateColumns(tests.get(credential.host)),
        })),
      }),
    ]);
  }

  async states(tenantId: string, productId: string): Promise<Map<string, HostCredentialTestState>> {
    const rows = await this.prisma.hostCredential.findMany({ where: { tenantId, productId } });
    return new Map(
      rows.flatMap((row) => {
        const state = stateOf(row);
        return state === null ? [] : [[row.host, state] as const];
      }),
    );
  }

  async testable(): Promise<TestableHostCredential[]> {
    const rows = await this.prisma.hostCredential.findMany({ where: { kind: { in: ["registry", "header"] } }, orderBy: { createdAt: "asc" } });
    return rows.map((row) => ({ id: row.id, tenantId: row.tenantId, productId: row.productId, credential: credentialOf(row), state: stateOf(row) }));
  }

  async record(id: string, state: HostCredentialTestState): Promise<void> {
    // A save during the test replaced the row, so its own test counts and this one changes nothing.
    await this.prisma.hostCredential.updateMany({ where: { id }, data: stateColumns(state) });
  }

  async health(tenantIds: readonly string[] | null): Promise<{ lastTestAt: Date | null; refused: RefusedHostCredential[] }> {
    const tenants = tenantIds === null ? {} : { tenantId: { in: [...tenantIds] } };
    const [last, rows] = await Promise.all([
      this.prisma.hostCredential.aggregate({ where: tenants, _max: { testedAt: true } }),
      this.prisma.hostCredential.findMany({
        where: { ...tenants, refusedAt: { not: null } },
        orderBy: [{ refusedAt: "asc" }, { host: "asc" }],
        include: { product: { select: { name: true, tenant: { select: { linearWorkspaceId: true } } } } },
      }),
    ]);
    return {
      lastTestAt: last._max.testedAt,
      refused: rows.flatMap((row) => {
        const state = stateOf(row);
        if (state === null) return [];
        const { name, tenant } = row.product;
        return [{ tenantId: row.tenantId, linearWorkspaceId: tenant.linearWorkspaceId, productId: row.productId, productName: name, kind: row.kind, host: row.host, state }];
      }),
    };
  }
}
