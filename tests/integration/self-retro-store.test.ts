import { describe, expect, it } from "vitest";
import { encryptSecret } from "~/domain/policy/crypto.js";
import { PrismaSelfRetroSettingsStore, PrismaSelfRetroStore } from "~/persistence/prisma/self-retro.prisma.js";
import { withDatabase, seedTenantProjectAndRun } from "./support/database.js";

const MASTER_KEY = "1f".repeat(32);

/** docs/specs/self-retro.md. Crossing tenant data needs consent: a tenant that does not share has no run in the export. */
describe("self retro store", () => {
  it("exports only the ended runs of the tenants that share their runs", async () => {
    await withDatabase(async (prisma) => {
      const shared = await seedTenantProjectAndRun(prisma);
      const private_ = await seedTenantProjectAndRun(prisma);
      const ended = { status: "FAILED", completedAt: new Date("2026-11-20T09:00:00Z") };
      await prisma.run.update({ where: { id: shared.runId }, data: ended });
      await prisma.run.update({ where: { id: private_.runId }, data: ended });
      const settings = new PrismaSelfRetroSettingsStore(prisma, [MASTER_KEY]);
      await settings.setShared(shared.tenantId, true);
      await settings.setShared(private_.tenantId, false);

      const tenants = (await settings.sharingTenants()).map((tenant) => tenant.id);
      expect(tenants).toContain(shared.tenantId);
      expect(tenants).not.toContain(private_.tenantId);
      const runs = await new PrismaSelfRetroStore(prisma).exportRuns(tenants, new Date("2026-11-18T09:00:00Z"), new Date("2026-11-25T09:00:00Z"), 200);
      expect(runs.map((run) => run.id)).toContain(shared.runId);
      expect(runs.map((run) => run.id)).not.toContain(private_.runId);
      expect(await new PrismaSelfRetroStore(prisma).exportRuns([], new Date(0), new Date(), 200)).toEqual([]);
    });
  });

  it("stores the self retro credential as cipher text and reads it back", async () => {
    await withDatabase(async (prisma) => {
      const settings = new PrismaSelfRetroSettingsStore(prisma, [MASTER_KEY]);
      await settings.write({
        schedule: "weekly",
        weekday: 1,
        hour: 9,
        timeZone: "Europe/London",
        runner: null,
        model: null,
        effort: null,
        costCapUsd: 5,
        credentialName: "ANTHROPIC_API_KEY",
        credential: "sk-ant-test-value",
        modelHost: null,
        upstreamReports: true,
      });
      const row = await prisma.installSettings.findUniqueOrThrow({ where: { id: "install" } });
      expect(row.selfRetroCredentialCipher).not.toContain("sk-ant-test-value");
      expect((await settings.read()).credential).toBe("sk-ant-test-value");
      expect(encryptSecret("x", [MASTER_KEY])).not.toBe("x");
    });
  });
});
