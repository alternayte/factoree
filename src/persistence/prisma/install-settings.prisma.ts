import type { InstallSettings as InstallSettingsRow } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { decryptSecret, encryptSecret, type MasterKeys } from "~/domain/policy/crypto.js";
import { EVIDENCE_STORES, type EvidenceStoreName, type InstallSettings, type InstallSettingsPatch, type InstallSettingsStore } from "~/domain/settings/install-settings.js";

const ROW_ID = "install";

/**
 * The install settings row. Every credential column holds AES-256-GCM cipher text under the
 * master key. A read decrypts, a write encrypts, and no plain credential reaches the database.
 */
export class PrismaInstallSettingsStore implements InstallSettingsStore {
  constructor(
    private readonly prisma: FactoreePrismaClient,
    private readonly masterKey: MasterKeys,
    /**
     * Receives every credential this store decrypts. The API and the worker pass it to the log
     * redactor, so a stored credential never reaches a log line (SDD section 60).
     */
    private readonly onCredential: (value: string) => void = () => undefined,
  ) {}

  private open(cipher: string | null): string | null {
    if (cipher === null) return null;
    const value = decryptSecret(cipher, this.masterKey);
    this.onCredential(value);
    return value;
  }

  /** undefined keeps the column, null clears it, and a string replaces it. */
  private seal(value: string | null | undefined): string | null | undefined {
    if (value === undefined || value === null) return value;
    return encryptSecret(value, this.masterKey);
  }

  private async row(): Promise<InstallSettingsRow> {
    return this.prisma.installSettings.upsert({ where: { id: ROW_ID }, create: { id: ROW_ID }, update: {} });
  }

  private toSettings(row: InstallSettingsRow): InstallSettings {
    return {
      github: {
        appId: row.githubAppId,
        appSlug: row.githubAppSlug,
        clientId: row.githubAppClientId,
        clientSecret: this.open(row.githubAppClientSecretCipher),
        privateKey: this.open(row.githubAppPrivateKeyCipher),
        webhookSecret: this.open(row.githubWebhookSecretCipher),
        baseUrl: row.githubBaseUrl,
        apiBaseUrl: row.githubApiBaseUrl,
      },
      linear: {
        clientId: row.linearClientId,
        clientSecret: this.open(row.linearClientSecretCipher),
        webhookSecret: this.open(row.linearWebhookSecretCipher),
      },
      sandbox: {
        image: row.sandboxImage,
        registryUsername: row.sandboxRegistryUsername,
        registryToken: this.open(row.sandboxRegistryTokenCipher),
      },
      gitAuthor: { name: row.gitAuthorName, email: row.gitAuthorEmail },
      objectStore: {
        endpoint: row.transcriptS3Endpoint,
        bucket: row.transcriptS3Bucket,
        region: row.transcriptS3Region,
        accessKey: row.transcriptS3AccessKey,
        secretKey: this.open(row.transcriptS3SecretKeyCipher),
      },
      webSearch: { exaApiKey: this.open(row.exaApiKeyCipher) },
      sayso: { url: row.saysoUrl, serviceKey: this.open(row.saysoServiceKeyCipher), appSlug: row.saysoAppSlug },
      evidenceStorage: (EVIDENCE_STORES as readonly string[]).includes(row.evidenceStorage) ? (row.evidenceStorage as EvidenceStoreName) : "linear",
      objectStoreTestedSha256: row.objectStoreTestedSha256,
      operatorTenantId: row.operatorTenantId,
      setupCompletedAt: row.setupCompletedAt,
    };
  }

  async read(): Promise<InstallSettings> {
    return this.toSettings(await this.row());
  }

  async update(patch: InstallSettingsPatch): Promise<InstallSettings> {
    const { github = {}, linear = {}, sandbox = {}, gitAuthor = {}, objectStore = {}, webSearch = {}, sayso = {} } = patch;
    const data = {
      githubAppId: github.appId,
      githubAppSlug: github.appSlug,
      githubAppClientId: github.clientId,
      githubAppClientSecretCipher: this.seal(github.clientSecret),
      githubAppPrivateKeyCipher: this.seal(github.privateKey),
      githubWebhookSecretCipher: this.seal(github.webhookSecret),
      githubBaseUrl: github.baseUrl,
      githubApiBaseUrl: github.apiBaseUrl,
      linearClientId: linear.clientId,
      linearClientSecretCipher: this.seal(linear.clientSecret),
      linearWebhookSecretCipher: this.seal(linear.webhookSecret),
      sandboxImage: sandbox.image,
      sandboxRegistryUsername: sandbox.registryUsername,
      sandboxRegistryTokenCipher: this.seal(sandbox.registryToken),
      gitAuthorName: gitAuthor.name,
      gitAuthorEmail: gitAuthor.email,
      transcriptS3Endpoint: objectStore.endpoint,
      transcriptS3Bucket: objectStore.bucket,
      transcriptS3Region: objectStore.region,
      transcriptS3AccessKey: objectStore.accessKey,
      transcriptS3SecretKeyCipher: this.seal(objectStore.secretKey),
      exaApiKeyCipher: this.seal(webSearch.exaApiKey),
      saysoUrl: sayso.url,
      saysoServiceKeyCipher: this.seal(sayso.serviceKey),
      evidenceStorage: patch.evidenceStorage,
      objectStoreTestedSha256: patch.objectStoreTestedSha256,
      operatorTenantId: patch.operatorTenantId,
    };
    const defined = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
    // DI-21.540. Another URL is another Sayso, so its app is not known.
    const newSayso = sayso.url !== undefined && sayso.url !== (await this.row()).saysoUrl;
    const row = await this.prisma.installSettings.upsert({
      where: { id: ROW_ID },
      create: { id: ROW_ID, ...defined },
      update: { ...defined, ...(newSayso ? { saysoAppSlug: null } : {}) },
    });
    return this.toSettings(row);
  }

  async recordSaysoApp(url: string, appSlug: string): Promise<void> {
    await this.prisma.installSettings.updateMany({ where: { id: ROW_ID, saysoUrl: url }, data: { saysoAppSlug: appSlug } });
  }

  async setupTokenHash(): Promise<string | null> {
    return (await this.row()).setupTokenHash;
  }

  async storeSetupTokenHash(hash: string): Promise<void> {
    await this.prisma.installSettings.upsert({
      where: { id: ROW_ID },
      create: { id: ROW_ID, setupTokenHash: hash },
      update: { setupTokenHash: hash },
    });
  }

  async completeSetup(at: Date): Promise<void> {
    await this.prisma.installSettings.update({
      where: { id: ROW_ID },
      data: { setupCompletedAt: at, setupTokenHash: null },
    });
  }
}
