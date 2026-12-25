// The demo company: its workspace, its people, the settings of its install and its sandbox providers.
// Every person, host and key here is invented.
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createPrismaClient, type FactoreePrismaClient } from "~/persistence/prisma/client.js";
import type { RawCatalog } from "~/domain/products/model-catalog.js";
import { PrismaInstallSettingsStore } from "~/persistence/prisma/install-settings.prisma.js";
import { PrismaModelCatalogStore } from "~/persistence/prisma/model-catalog.prisma.js";
import { PrismaTenantRegistry } from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaSandboxProviderStore } from "~/persistence/prisma/sandbox-provider.prisma.js";
import { DAY, DEMO_NOW, HOUR, MINUTE, ago } from "../clock.js";
import { INSTALLATIONS } from "../github-stub.js";
import { uuid } from "../ids.js";

export const WORKSPACE = { id: uuid("workspace-acme"), name: "Acme" };
export const PEOPLE = {
  ada: { id: uuid("person-ada"), name: "Ada Park", email: "ada.park@example.com" },
  sam: { id: uuid("person-sam"), name: "Sam Okafor", email: "sam.okafor@example.com" },
  mina: { id: uuid("person-mina"), name: "Mina Costa", email: "mina.costa@example.com" },
} as const;

/** What every part of the seed needs. */
export interface World {
  prisma: FactoreePrismaClient;
  masterKey: string;
  tenantId: string;
}


/** An RSA key that signs nothing outside the stub. It is made for this capture and never written to disk. */
export const seedInstallSettings = async (prisma: FactoreePrismaClient, masterKey: string, githubApiUrl: string, privateKey: string): Promise<void> => {
  await new PrismaInstallSettingsStore(prisma, masterKey).update({
    github: {
      appId: "1204417",
      appSlug: "factoree-acme",
      clientId: "Iv23lidemo0factoree1",
      clientSecret: "demo-client-secret",
      privateKey,
      webhookSecret: "demo-webhook-secret",
      apiBaseUrl: githubApiUrl,
    },
    linear: { clientId: "f0c17a2b4c9e8d10b356", clientSecret: "demo-linear-secret", webhookSecret: "demo-linear-webhook-secret" },
  });
};

export const seedProviders = async (prisma: FactoreePrismaClient, masterKey: string): Promise<void> => {
  const providers = new PrismaSandboxProviderStore(prisma, masterKey);
  await providers.create({
    name: "Kiln, build host",
    type: "kiln",
    url: "https://kiln.acme.example",
    apiKey: "demo-kiln-key",
    maxLive: 12,
    vcpus: 4,
    memoryMb: 4096,
    memoryBudgetMb: 65_536,
    maxVcpus: 8,
    maxMemoryMb: 16_384,
    priority: 1,
    enabled: true,
  });
  await providers.create({
    name: "E2B, spillover",
    type: "e2b",
    url: null,
    apiKey: "demo-e2b-key",
    maxLive: 6,
    vcpus: 4,
    memoryMb: 4096,
    memoryBudgetMb: null,
    maxVcpus: null,
    maxMemoryMb: null,
    priority: 2,
    enabled: true,
  });
};

/** The catalog that models.dev served, cut to the providers of the demo, so no capture calls it. */
export const seedModelCatalog = async (prisma: FactoreePrismaClient): Promise<void> => {
  const data = JSON.parse(readFileSync(new URL("../model-catalog.json", import.meta.url), "utf8")) as RawCatalog;
  await new PrismaModelCatalogStore(prisma).write({ etag: null, data, fetchedAt: DEMO_NOW });
};

const seedPeople = async (prisma: FactoreePrismaClient, tenantId: string): Promise<void> => {
  const since = { createdAt: ago(62 * DAY), updatedAt: ago(2 * DAY) };
  for (const person of Object.values(PEOPLE)) {
    await prisma.user.create({ data: { ...person, emailVerified: true, ...since } });
    await prisma.account.create({ data: { id: `account-${person.id}`, accountId: `linear-${person.id}`, providerId: "linear", userId: person.id, ...since } });
    await prisma.linearMember.create({ data: { linearUserId: `linear-${person.id}`, tenantId, admin: person !== PEOPLE.sam, checkedAt: ago(20 * MINUTE) } });
  }
};

/** Signs Ada in and gives the value of the better-auth session cookie. */
export const signIn = async ({ prisma, masterKey }: Pick<World, "prisma" | "masterKey">): Promise<string> => {
  const token = randomBytes(24).toString("hex");
  await prisma.session.create({
    data: { id: uuid("session-ada"), token, userId: PEOPLE.ada.id, expiresAt: new Date(DEMO_NOW.getTime() + 7 * DAY), createdAt: ago(HOUR), updatedAt: ago(HOUR) },
  });
  // The API derives the same secret from the master key (src/http/auth).
  const secret = Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "hex"), Buffer.alloc(0), "factoree-auth-secret", 32)).toString("hex");
  return encodeURIComponent(`${token}.${createHmac("sha256", secret).update(token).digest("base64")}`);
};

/** The bucket of the demo install. Nothing connects to it. */
export const OBJECT_STORE = { endpoint: "https://s3.acme.example", bucket: "acme-factoree", region: "eu-central-1", accessKey: "acme-factoree-writer", secretKey: "demo-object-store-secret" };

export const seedWorld = async (databaseUrl: string, masterKey: string, githubApiUrl: string, privateKey: string): Promise<World> => {
  const prisma = createPrismaClient(databaseUrl);
  // The triggers stamp a status change with the database clock. The seed writes these rows with their own times.
  await prisma.$executeRawUnsafe(`ALTER TABLE "Run" DISABLE TRIGGER USER`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "repository_setup" DISABLE TRIGGER USER`);

  const tenants = new PrismaTenantRegistry(prisma, masterKey);
  const tenant = await tenants.putInstallation({
    linearWorkspaceId: WORKSPACE.id,
    workspaceName: WORKSPACE.name,
    accessToken: "demo-linear-token",
    refreshToken: "demo-linear-refresh-token",
    expiresAt: new Date(DEMO_NOW.getTime() + DAY),
    appUserId: uuid("linear-app-user"),
    scopes: ["read", "write", "app:assignable", "app:mentionable"],
  });
  for (const installation of Object.values(INSTALLATIONS)) await tenants.putGitHubInstallation(tenant.id, installation.id, installation.accountLogin);

  await seedInstallSettings(prisma, masterKey, githubApiUrl, privateKey);
  const settings = new PrismaInstallSettingsStore(prisma, masterKey);
  await settings.update({
    gitAuthor: { name: "Factoree", email: "factoree@acme.example" },
    objectStore: OBJECT_STORE,
    webSearch: { exaApiKey: "demo-exa-key" },
    sayso: { url: "https://sayso.acme.example", serviceKey: "demo-sayso-key" },
    evidenceStorage: "s3",
    operatorTenantId: tenant.id,
  });
  await settings.recordSaysoApp("https://sayso.acme.example", "sayso-acme");
  await settings.completeSetup(ago(61 * DAY));
  await seedProviders(prisma, masterKey);
  await seedModelCatalog(prisma);
  await seedPeople(prisma, tenant.id);
  return { prisma, masterKey, tenantId: tenant.id };
};
