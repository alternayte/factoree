import { describe, expect, it } from "vitest";
import type { HostCredentialTestState } from "~/domain/products/host-credential-health.js";
import type { HostCredential } from "~/domain/products/host-credentials.js";
import { PrismaHostCredentialStore } from "~/persistence/prisma/host-credential.prisma.js";
import { seedTenantProjectAndRun, withDatabase } from "./support/database.js";

const nuget: HostCredential = {
  kind: "header",
  host: "nuget.pkg.github.com",
  username: null,
  headerName: "Authorization",
  pathPrefix: "/acme/",
  realmHost: null,
  realmPath: null,
  redirectHosts: [],
  repositories: [],
  githubInstallationId: null,
};
const refusedAt = new Date("2026-12-23T06:00:00Z");
const refused: HostCredentialTestState = { result: "refused", answer: "answered 401", testedAt: refusedAt, refusedAt };

/** docs/specs/host-credential-health.md. The test columns of `host_credential`. */
describe("PrismaHostCredentialStore health", () => {
  it("shows a refusal to its tenant only, and drops a late test of a credential that a save replaced", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId } = await seedTenantProjectAndRun(prisma);
      const productId = (await prisma.product.findFirstOrThrow({ where: { tenantId } })).id;
      const store = new PrismaHostCredentialStore(prisma);
      await store.replace(tenantId, productId, [nuget], new Map());
      const [old] = await store.testable();
      await store.record(old?.id ?? "", refused);
      expect((await store.health([tenantId])).refused).toMatchObject([{ productId, host: "nuget.pkg.github.com", state: refused }]);
      expect(await store.health(["another-tenant"])).toEqual({ lastTestAt: null, refused: [] });
      expect((await store.health(null)).refused).toHaveLength(1);

      const accepted: HostCredentialTestState = { result: "accepted", answer: "answered 200", testedAt: new Date("2026-12-23T07:00:00Z"), refusedAt: null };
      await store.replace(tenantId, productId, [nuget], new Map([[nuget.host, accepted]]));
      await store.record(old?.id ?? "", refused);
      expect((await store.health(null)).refused).toEqual([]);
      expect((await store.states(tenantId, productId)).get(nuget.host)).toEqual(accepted);
    });
  });
});
