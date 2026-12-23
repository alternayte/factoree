import { PrismaSelfRetroSettingsStore } from "~/persistence/prisma/self-retro.prisma.js";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedTenantProjectAndRun, startDatabase, withDatabase } from "./support/database.js";
import { seedAdminKey, testServerEnv, TEST_PUBLIC_URL, unusedSetupCalls } from "./support/admin-access.js";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { formatRotationReport, rotateMasterKey } from "~/persistence/prisma/key-rotation.prisma.js";
import { PrismaInstallSettingsStore } from "~/persistence/prisma/install-settings.prisma.js";
import { PrismaSandboxProviderStore } from "~/persistence/prisma/sandbox-provider.prisma.js";
import {
  PrismaProductRegistry,
  PrismaRepositoryRegistry,
  PrismaSecretStore,
  PrismaTenantRegistry,
} from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaRunRepository } from "~/persistence/prisma/run-repository.prisma.js";
import { PrismaRunStopLog } from "~/persistence/prisma/run-stop.prisma.js";
import { PrismaWebhookLog } from "~/persistence/prisma/webhook-log.prisma.js";
import { artifactLinkOf, newOpenToken, openLinkToken } from "~/domain/evidence/artifact-links.js";
import { encryptSecret, keyIdOf, MasterKeyMismatchError, type MasterKeys } from "~/domain/policy/crypto.js";
import { DelegationService } from "~/domain/runs/delegation-service.js";
import { DiscoveryService } from "~/domain/products/discovery-service.js";
import { AuthHandle } from "~/http/auth/auth.js";
import { buildServer } from "~/http/server.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";

/**
 * docs/specs/operations-and-key-rotation.md. `factoree rotate-key` against PostgreSQL: every
 * credential reads under the new key, a second run changes nothing, the old key alone names both
 * key ids, an open link from before the rotation still opens, and an API key still calls the API.
 */

const OLD = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0";
const NEW = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const WORKSPACE = "ws-rotation";

/** Cipher text in the format of releases before 0.29.0, which names no key. */
const v1 = (plaintext: string, keyHex: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
};

const logger = createLogger({ level: "error", redactor: new Redactor(), sink: () => undefined });
const S3_ENV = {
  FACTOREE_S3_ENDPOINT: "https://s3.example.test",
  FACTOREE_S3_BUCKET: "evidence",
  FACTOREE_S3_REGION: "eu-west-1",
  FACTOREE_S3_ACCESS_KEY: "AKIAEXAMPLE",
  FACTOREE_S3_SECRET_KEY: "secret-example",
};

let prisma: FactoreePrismaClient;
let stop: () => Promise<void>;
let tenantId: string;
let productId: string;
let runId: string;

const serverOn = (masterKey: string) => {
  const settings = new PrismaInstallSettingsStore(prisma, masterKey);
  const auth = new AuthHandle({ prisma, settings, publicUrl: TEST_PUBLIC_URL, masterKey, logger });
  const tenants = new PrismaTenantRegistry(prisma, masterKey);
  const fakeTeams = { resolveTeamKey: () => Promise.resolve(null), resolveTeamId: () => Promise.resolve(null) };
  const app = buildServer({
    env: { ...testServerEnv, ...S3_ENV, FACTOREE_MASTER_KEY: masterKey },
    version: "test",
    logger,
    prisma,
    settings,
    auth,
    setup: unusedSetupCalls,
    tenants,
    products: new PrismaProductRegistry(prisma),
    repositories: new PrismaRepositoryRegistry(prisma),
    linearTeams: fakeTeams,
    secrets: new PrismaSecretStore(prisma, masterKey),
    runs: new PrismaRunRepository(prisma),
    delegation: new DelegationService({
      tenants,
      products: new PrismaProductRegistry(prisma),
      repositories: new PrismaRepositoryRegistry(prisma),
      webhookLog: new PrismaWebhookLog(prisma),
      starter: { start: vi.fn(), signalStop: vi.fn(), signalHumanInput: vi.fn(), startDraft: vi.fn() },
      stops: new PrismaRunStopLog(prisma),
      refusalNotifier: { postFailure: () => Promise.resolve(undefined), postResponse: () => Promise.resolve(undefined) },
      logger,
      repositoryBaseUrl: () => Promise.resolve("https://github.com"),
    }),
    discovery: new DiscoveryService(
      { listInstallationRepositories: () => Promise.reject(new Error("unused")), readConfig: () => Promise.reject(new Error("unused")), listFiles: () => Promise.reject(new Error("unused")) },
      new PrismaProductRegistry(prisma),
      new PrismaRepositoryRegistry(prisma),
      fakeTeams,
      logger,
    ),
    startInstallationSync: () => Promise.reject(new Error("unused")),
    recordPullRequestPreview: () => Promise.reject(new Error("unused")),
  });
  return { app, auth };
};

/** Every credential the stores read, by the keys given. */
const readAll = async (keys: MasterKeys) => {
  const settings = await new PrismaInstallSettingsStore(prisma, keys).read();
  const providers = await new PrismaSandboxProviderStore(prisma, keys).list();
  const installation = await new PrismaTenantRegistry(prisma, keys).getInstallation(WORKSPACE);
  const secret = await new PrismaSecretStore(prisma, keys).get(tenantId, productId, "API_TOKEN");
  return {
    github: [settings.github.clientSecret, settings.github.privateKey, settings.github.webhookSecret],
    linear: [settings.linear.clientSecret, settings.linear.webhookSecret],
    registryToken: settings.sandbox.registryToken,
    objectStoreSecret: settings.objectStore.secretKey,
    exa: settings.webSearch.exaApiKey,
    sayso: settings.sayso.serviceKey,
    selfRetro: (await new PrismaSelfRetroSettingsStore(prisma, keys).read()).credential,
    provider: providers.map((provider) => provider.apiKey),
    installation: [installation?.accessToken, installation?.refreshToken],
    secret,
  };
};

beforeAll(async () => {
  const database = await startDatabase();
  stop = database.stop;
  prisma = createPrismaClient(database.url);
  ({ tenantId, productId, runId } = await seedTenantProjectAndRun(prisma));
  await prisma.tenant.update({ where: { id: tenantId }, data: { linearWorkspaceId: WORKSPACE } });
}, 120_000);

afterAll(async () => {
  await prisma.$disconnect();
  await stop();
});

describe("factoree rotate-key", () => {
  it("re-encrypts every credential, keeps open links and API keys, and a second run changes nothing", async () => {
    // The install before the rotation, under the old key. One column holds v1 cipher text, as a
    // release before 0.29.0 wrote it.
    await prisma.installSettings.create({
      data: {
        id: "install",
        githubAppClientSecretCipher: encryptSecret("gh-client-secret", OLD),
        githubAppPrivateKeyCipher: encryptSecret("gh-private-key", OLD),
        githubWebhookSecretCipher: encryptSecret("gh-webhook", OLD),
        linearClientSecretCipher: encryptSecret("linear-client-secret", OLD),
        linearWebhookSecretCipher: encryptSecret("linear-webhook", OLD),
        sandboxRegistryTokenCipher: encryptSecret("registry-token", OLD),
        transcriptS3SecretKeyCipher: encryptSecret("s3-secret", OLD),
        exaApiKeyCipher: v1("exa-key", OLD),
        saysoServiceKeyCipher: encryptSecret("sayso-key", OLD),
        // docs/specs/self-retro.md, DI-21.431. The install's own self retro runner credential.
        selfRetroCredentialCipher: encryptSecret("self-retro-key", OLD),
      },
    });
    await prisma.sandboxProvider.create({
      data: { id: "kiln", name: "Kiln", type: "kiln", url: "https://kiln.example.test", apiKeyCipher: encryptSecret("kiln-key", OLD), maxLive: 6, priority: 1, enabled: true },
    });
    await new PrismaTenantRegistry(prisma, OLD).putInstallation({ linearWorkspaceId: WORKSPACE, workspaceName: "Rotation", accessToken: "linear-access", refreshToken: "linear-refresh" });
    await new PrismaSecretStore(prisma, OLD).put(tenantId, productId, "API_TOKEN", "product-secret");
    const before = await readAll(OLD);

    const { auth: oldAuth } = serverOn(OLD);
    const { key, userId } = await seedAdminKey(prisma, oldAuth, { workspaces: [WORKSPACE] });
    const now = new Date();
    await prisma.session.create({ data: { id: randomUUID(), token: randomUUID(), userId, expiresAt: new Date(now.getTime() + 86_400_000), createdAt: now, updatedAt: now } });
    await prisma.account.updateMany({ where: { userId }, data: { accessToken: "sealed-by-better-auth", refreshToken: "sealed", idToken: "sealed" } });

    // A screenshot from before 0.29.0 has no open token: its posted link, in an evidence row, is the
    // HMAC under the old key text in lower case. A second one was never posted.
    const legacy = await prisma.storedArtifact.create({
      data: { tenantId, runId, kind: "screenshot", name: "VAL-1.png", contentType: "image/png", objectKey: `evidence/${tenantId}/${runId}/a-VAL-1.png`, bytes: 3, sha256: "a" },
    });
    const legacyLink = `${TEST_PUBLIC_URL}/artifacts/${legacy.id}/${openLinkToken(OLD, legacy.id)}`;
    await prisma.evidence.create({ data: { tenantId, runId, kind: "screenshot", source: "VAL-1", sha256: "a", storageRef: legacyLink, metadata: {}, idempotencyKey: `legacy-${legacy.id}` } });
    const unposted = await prisma.storedArtifact.create({
      data: { tenantId, runId, kind: "screenshot", name: "VAL-0.png", contentType: "image/png", objectKey: `evidence/${tenantId}/${runId}/c-VAL-0.png`, bytes: 3, sha256: "c" },
    });

    // DI-21.329. The operator pastes the old key in upper case. The issued link decides the case.
    const report = await rotateMasterKey(prisma, { current: NEW, previous: OLD.toUpperCase() });
    expect(Object.fromEntries(report.columns.map((column) => [column.column, column.changed]))).toEqual({
      "LinearInstallation.accessTokenCipher": 1,
      "LinearInstallation.refreshTokenCipher": 1,
      "SandboxProvider.apiKeyCipher": 1,
      "ProductSecret.valueCipher": 1,
      "InstallSettings.githubAppClientSecretCipher": 1,
      "InstallSettings.githubAppPrivateKeyCipher": 1,
      "InstallSettings.githubWebhookSecretCipher": 1,
      "InstallSettings.linearClientSecretCipher": 1,
      "InstallSettings.linearWebhookSecretCipher": 1,
      "InstallSettings.sandboxRegistryTokenCipher": 1,
      "InstallSettings.transcriptS3SecretKeyCipher": 1,
      "InstallSettings.exaApiKeyCipher": 1,
      "InstallSettings.saysoServiceKeyCipher": 1,
      "InstallSettings.selfRetroCredentialCipher": 1,
    });
    expect(report.openTokensFilled).toBe(2);
    expect(report.openTokenKeyText).toBe("in lower case");
    expect((await prisma.storedArtifact.findUniqueOrThrow({ where: { id: unposted.id } })).openToken).toBe(openLinkToken(OLD, unposted.id));
    expect(report.sessionsDeleted).toBe(1);
    expect(report.accountsCleared).toBe(1);
    const printed = formatRotationReport(report);
    for (const value of ["gh-client-secret", "kiln-key", "linear-access", "product-secret", "exa-key", "sayso-key", "self-retro-key"]) expect(printed).not.toContain(value);

    // Every credential reads the same under the new key alone.
    expect(await readAll(NEW)).toEqual(before);

    // A second run changes nothing.
    const again = await rotateMasterKey(prisma, { current: NEW, previous: OLD.toUpperCase() });
    expect(again.changed).toBe(0);
    expect(again.columns.every((column) => column.changed === 0)).toBe(true);
    expect(formatRotationReport(again)).toContain("0 change(s) in total");

    // The old key alone reads no credential, and the error names both key ids.
    const failed = await new PrismaInstallSettingsStore(prisma, OLD).read().catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(MasterKeyMismatchError);
    expect((failed as Error).message).toContain(keyIdOf(NEW));
    expect((failed as Error).message).toContain(keyIdOf(OLD));

    // Browser sessions and the encrypted sign-in tokens are gone. The API key still works.
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.account.findMany({ where: { userId }, select: { accessToken: true, refreshToken: true, idToken: true } })).toEqual([
      { accessToken: null, refreshToken: null, idToken: null },
    ]);
    const { app } = serverOn(NEW);
    await app.ready();
    try {
      const runs = await app.inject({ method: "GET", url: `/admin/runs?linearWorkspaceId=${WORKSPACE}`, headers: { authorization: `Bearer ${key}` } });
      expect(runs.statusCode).toBe(200);

      // The open link posted before the rotation still opens, and only with its token.
      expect((await app.inject({ url: legacyLink.replace(TEST_PUBLIC_URL, "") })).statusCode).toBe(302);
      expect((await app.inject({ url: `/artifacts/${legacy.id}/${newOpenToken()}` })).statusCode).toBe(404);

      // A screenshot of a run after the rotation opens through its own random token.
      const fresh = await prisma.storedArtifact.create({
        data: { tenantId, runId, kind: "screenshot", name: "VAL-2.png", contentType: "image/png", objectKey: `evidence/${tenantId}/${runId}/b-VAL-2.png`, bytes: 3, sha256: "b", openToken: newOpenToken() },
      });
      expect((await app.inject({ url: artifactLinkOf(TEST_PUBLIC_URL, { ...fresh, openToken: fresh.openToken! }).replace(TEST_PUBLIC_URL, "") })).statusCode).toBe(302);
    } finally {
      await app.close();
    }
  });

  it("changes no row when one credential opens under neither key", async () => {
    const stranger = "ff".repeat(32);
    await prisma.productSecret.updateMany({ where: { productId }, data: { valueCipher: encryptSecret("lost", stranger) } });
    await prisma.installSettings.update({ where: { id: "install" }, data: { githubWebhookSecretCipher: encryptSecret("still-old", NEW) } });
    const snapshot = await prisma.installSettings.findUniqueOrThrow({ where: { id: "install" } });
    const NEWER = "1".repeat(32) + "2".repeat(32);
    await expect(rotateMasterKey(prisma, { current: NEWER, previous: NEW })).rejects.toThrow(
      new RegExp(`ProductSecret\\.valueCipher of row .*key id ${keyIdOf(stranger)}.*${keyIdOf(NEWER)}, ${keyIdOf(NEW)}`),
    );
    expect(await prisma.installSettings.findUniqueOrThrow({ where: { id: "install" } })).toEqual(snapshot);
  });

  // DI-21.329. An old key that signed none of the posted links, in any letter case, is the wrong key.
  it("refuses to fill open tokens when no case of the old key matches a posted link", async () => {
    await withDatabase(async (db) => {
      const seeded = await seedTenantProjectAndRun(db);
      const artifact = await db.storedArtifact.create({
        data: { tenantId: seeded.tenantId, runId: seeded.runId, kind: "video", name: "VAL-1.webm", contentType: "video/webm", objectKey: "evidence/x", bytes: 3, sha256: "v" },
      });
      const posted = `${TEST_PUBLIC_URL}/artifacts/${artifact.id}/${openLinkToken("ee".repeat(32), artifact.id)}`;
      await db.evidence.create({ data: { tenantId: seeded.tenantId, runId: seeded.runId, kind: "video", source: "VAL-1", sha256: "v", storageRef: posted, metadata: {}, idempotencyKey: "posted" } });
      await expect(rotateMasterKey(db, { current: NEW, previous: OLD })).rejects.toThrow(/1 open link\(s\) that Factoree posted before 0\.29\.0 match no letter case of FACTOREE_MASTER_KEY_PREVIOUS/);
      expect((await db.storedArtifact.findUniqueOrThrow({ where: { id: artifact.id } })).openToken).toBeNull();
    });
  });
});
