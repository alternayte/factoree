import type { FastifyInstance } from "fastify";
import type { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import { z } from "zod";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { applyPatch, saysoConnectionOf, type InstallSettingsStore, type SandboxSettings, type SaysoConnection } from "~/domain/settings/install-settings.js";
import { completeBucket, effectiveBucket, lockedBucketFields, objectStoreFingerprint, objectStoreTested } from "~/domain/retro/transcript.js";
import { S3ObjectStore } from "~/adapters/s3/s3-object-store.js";
import { randomUUID } from "node:crypto";
import { HttpSaysoClient } from "~/adapters/sayso/sayso-client.js";
import { SaysoError, type SaysoClient } from "~/domain/review/sayso.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { linearInstallUrl } from "~/adapters/linear/linear-app-flows.js";
import { missingGitHubAccess, type GitHubAppInstallation } from "~/adapters/github/app-manifest.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";
import type { AuthHandle } from "../auth/auth.js";
import { principalOf } from "../auth/admin-guard.js";
import { signFlowState } from "../setup/setup-token.js";
import {
  apiKeySchema,
  githubAccessSchema,
  installSettingsUpdateSchema,
  installSettingsViewSchema,
  linearInstallCallbackUrl,
  linearTeamSchema,
  meSchema,
  sandboxSettingsProblem,
  viewInstallSettings,
  type ObjectStoreEnv,
  workspaceQuerySchema,
  workspaceSchema,
} from "./schemas.js";

export interface SettingsRouteDependencies {
  prisma: FactoreePrismaClient;
  settings: InstallSettingsStore;
  tenants: TenantRegistry;
  auth: AuthHandle;
  publicUrl: string;
  /** docs/specs/sandbox-url.md. FACTOREE_SANDBOX_URL. Absent means the public URL. */
  sandboxUrl?: string | undefined;
  masterKey: string;
  localSandboxAllowed: boolean;
  /** The Temporal namespace of the install. The UI links into the Temporal UI under it. */
  temporalNamespace: string;
  /** The teams of a set-up workspace, read with the Linear app token of that workspace. */
  listLinearTeams: (linearWorkspaceId: string) => Promise<Array<{ id: string; key: string; name: string }>>;
  /** docs/specs/run-speed.md. A new provider, image or size makes every warm snapshot stale. */
  buildAhead?: Pick<BuildAheadTrigger, "afterTemplateChange">;
  /** docs/specs/retro-agent.md. The transcript bucket env vars, which lock their fields. */
  objectStoreEnv?: ObjectStoreEnv;
  /**
   * docs/specs/pr-live-state.md, DI-21.406. Reads one GitHub App installation with its accepted
   * permissions. Absent in a server that reads none.
   */
  readGitHubAccess?: (installationId: string) => Promise<GitHubAppInstallation | null>;
  /** The object store client of a test. A unit test passes a fake. */
  objectStoreFor?: (location: { endpoint: string; bucket: string; region: string; accessKey: string; secretKey: string }) => Pick<S3ObjectStore, "put" | "get" | "delete">;
  /** docs/specs/sayso-early-review.md. The Sayso client of a test. */
  saysoFor?: (connection: SaysoConnection) => Pick<SaysoClient, "connection">;
}

/**
 * docs/specs/run-speed.md. The install sandbox settings that decide the template a warm snapshot
 * belongs to. docs/specs/sandbox-provider-spillover.md: the provider and the size belong to each
 * provider, and its own routes request the build-ahead.
 */
const templateOf = (sandbox: SandboxSettings): string => JSON.stringify([sandbox.image]);

const createKeySchema = z
  .object({
    name: z.string().min(1).max(32),
    /** Days until the key expires. Absent means no expiry. */
    expiresInDays: z.number().int().positive().max(365).optional(),
  })
  .strict();

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** docs/specs/release-0-1-0.md. Install settings, workspaces and API keys. */
export const registerSettingsRoutes = (app: FastifyInstance, dependencies: SettingsRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  app.get(
    "/admin/me",
    { schema: { tags: ["session"], operationId: "getMe", summary: "Read your account", description: "Answers your workspaces, and whether you are an install admin.", security: SESSION_SECURITY, response: { 200: schemaOf(meSchema) } } },
    async (request) => {
      // The guard admitted the caller, so the principal and its user exist.
      const principal = principalOf(request);
      const user = await dependencies.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
      return {
        userId: principal.userId,
        name: user.name,
        email: user.email,
        image: user.image,
        apiKeyId: principal.apiKeyId,
        memberships: principal.memberships,
        operatorAdmin: principal.operatorAdmin,
        temporalNamespace: dependencies.temporalNamespace,
      };
    },
  );

  // docs/specs/pr-live-state.md, DI-21.406. Each GitHub App installation of the caller's workspaces,
  // with the permissions and events it has not accepted, such as `checks: write` for the state check.
  app.get(
    "/admin/github-access",
    {
      schema: {
        tags: ["install"],
        operationId: "getInstallGitHubAccess",
        summary: "List the GitHub App installations",
        description: "Names each permission and event that an installation did not accept.",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(githubAccessSchema), 503: errorSchema },
      },
    },
    async (request, reply) => {
      const read = dependencies.readGitHubAccess;
      if (read === undefined) return reply.code(503).send({ error: "this server reads no GitHub App installation" });
      const tenantIds = principalOf(request).memberships.map((membership) => membership.tenantId);
      const bound = await dependencies.prisma.gitHubInstallation.findMany({ where: { tenantId: { in: tenantIds } }, orderBy: { accountLogin: "asc" } });
      const installations = await Promise.all(
        bound.map(async (row) => {
          const repositories = (
            await dependencies.prisma.repository.findMany({
              where: { tenantId: row.tenantId, githubInstallationId: row.githubInstallationId, absentSince: null },
              select: { fullName: true },
              orderBy: { fullName: "asc" },
            })
          ).map((repository) => repository.fullName);
          const base = { installationId: row.githubInstallationId, repositories };
          try {
            const installation = await read(row.githubInstallationId);
            if (installation === null) {
              return { ...base, accountLogin: row.accountLogin, settingsUrl: null, missingPermissions: [], missingEvents: [], error: "The installation belongs to another GitHub App, or it was removed." };
            }
            const missing = missingGitHubAccess(installation);
            return { ...base, accountLogin: installation.accountLogin, settingsUrl: installation.settingsUrl, missingPermissions: missing.permissions, missingEvents: missing.events, error: null };
          } catch (error) {
            return { ...base, accountLogin: row.accountLogin, settingsUrl: null, missingPermissions: [], missingEvents: [], error: `Factoree could not read the installation: ${(error as Error).message}` };
          }
        }),
      );
      return { installations };
    },
  );

  app.get(
    "/admin/install-settings",
    {
      schema: {
        tags: ["install"],
        operationId: "getInstallSettings",
        summary: "Read the install settings",
        description: "Answers whether each secret is stored, never its value.",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(installSettingsViewSchema) },
      },
    },
    async () =>
      viewInstallSettings(await dependencies.settings.read(), dependencies.publicUrl, dependencies.localSandboxAllowed, dependencies.objectStoreEnv, dependencies.sandboxUrl),
  );

  app.put(
    "/admin/install-settings",
    {
      schema: {
        tags: ["install"],
        operationId: "updateInstallSettings",
        summary: "Change the install settings",
        description: "Changes only the fields that the body holds. It refuses a field that an environment variable sets.",
        access: "install-admin",
        security: SESSION_SECURITY,
        body: schemaOf(installSettingsUpdateSchema),
        response: { 200: schemaOf(installSettingsViewSchema), 403: errorSchema, 422: errorSchema },
      },
    },
    async (request, reply) => {
      // DI-14.53. The install settings belong to the operator of the install, so only a Linear
      // admin of the workspace that ran setup changes them.
      if (!principalOf(request).operatorAdmin) {
        return reply.code(403).send({ error: "only a Linear admin of the setup workspace changes the install settings" });
      }
      const body = installSettingsUpdateSchema.safeParse(request.body);
      if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
      const current = await dependencies.settings.read();
      const sandbox = applyPatch(current.sandbox, body.data.sandbox);
      const problem = sandboxSettingsProblem(sandbox);
      if (problem !== null) return reply.code(422).send({ error: problem });
      // docs/specs/retro-agent.md. An env var wins and locks its field: the owner's env-over-UI rule.
      const locked = lockedBucketFields(dependencies.objectStoreEnv ?? {});
      const lockedChange = locked.find((field) => body.data.objectStore?.[field] !== undefined);
      if (lockedChange !== undefined) return reply.code(422).send({ error: `an env var sets the object store ${lockedChange}, so it is locked` });
      // docs/specs/s3-object-store.md. The env var locks the choice, and S3 needs a tested object store.
      if (body.data.evidenceStorage !== undefined) {
        if (dependencies.objectStoreEnv?.FACTOREE_EVIDENCE_STORAGE !== undefined) {
          return reply.code(422).send({ error: "FACTOREE_EVIDENCE_STORAGE sets the evidence store, so it is locked" });
        }
        const objectStore = applyPatch(current.objectStore, body.data.objectStore);
        if (body.data.evidenceStorage === "s3" && !objectStoreTested(objectStore, current.objectStoreTestedSha256, dependencies.objectStoreEnv ?? {})) {
          return reply.code(422).send({ error: "S3 needs a complete object store that passed Test object store" });
        }
      }
      if (dependencies.objectStoreEnv?.FACTOREE_WEB_SEARCH_EXA_API_KEY !== undefined && body.data.webSearch?.exaApiKey !== undefined) {
        return reply.code(422).send({ error: "FACTOREE_WEB_SEARCH_EXA_API_KEY sets the Exa key, so it is locked" });
      }
      // docs/specs/sayso-early-review.md, DI-21.531. The stored key goes to no other host, so a new URL needs its key.
      const saysoUrl = body.data.sayso?.url;
      if (saysoUrl !== undefined && saysoUrl !== null && saysoUrl !== current.sayso.url && current.sayso.serviceKey !== null && body.data.sayso?.serviceKey === undefined) {
        return reply.code(422).send({ error: "a new Sayso URL needs its service key: enter the service key too" });
      }
      const updated = await dependencies.settings.update(body.data);
      if (templateOf(current.sandbox) !== templateOf(updated.sandbox)) await dependencies.buildAhead?.afterTemplateChange();
      return viewInstallSettings(updated, dependencies.publicUrl, dependencies.localSandboxAllowed, dependencies.objectStoreEnv, dependencies.sandboxUrl);
    },
  );

  // docs/specs/s3-object-store.md. Puts, reads and deletes one probe object with the effective
  // object store, and stores the fingerprint of the settings that passed.
  app.post(
    "/admin/install-settings/object-store/test",
    {
      schema: {
        tags: ["install"],
        operationId: "testObjectStore",
        summary: "Test the object store",
        description: "Writes, reads and deletes one object in the bucket.",
        access: "install-admin",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(z.object({ ok: z.boolean(), error: z.string().nullable() })), 403: errorSchema },
      },
    },
    async (request, reply) => {
      if (!principalOf(request).operatorAdmin) {
        return reply.code(403).send({ error: "only a Linear admin of the setup workspace changes the install settings" });
      }
      const current = await dependencies.settings.read();
      const effective = effectiveBucket(current.objectStore, dependencies.objectStoreEnv ?? {});
      const bucket = completeBucket(effective);
      if (bucket === null) return { ok: false, error: "the object store needs an endpoint, a bucket, an access key and a secret key" };
      const store = (dependencies.objectStoreFor ?? ((location) => new S3ObjectStore(location)))(bucket);
      const key = `factoree-probe/${randomUUID()}.txt`;
      const body = Buffer.from(`factoree object store test ${new Date().toISOString()}`, "utf8");
      try {
        await store.put(key, body, "text/plain");
        const read = await store.get(key);
        if (read === null || !read.equals(body)) throw new Error("the probe object read back different bytes");
        await store.delete(key);
      } catch (error) {
        await dependencies.settings.update({ objectStoreTestedSha256: null });
        const message = (error instanceof Error ? error.message : String(error)).split(bucket.secretKey).join("[redacted]");
        return { ok: false, error: message.slice(0, 500) };
      }
      await dependencies.settings.update({ objectStoreTestedSha256: objectStoreFingerprint(effective) });
      return { ok: true, error: null };
    },
  );

  // docs/specs/sayso-early-review.md. Reads the version of the stored Sayso with the stored service key.
  app.post(
    "/admin/install-settings/sayso/test",
    {
      schema: {
        tags: ["install"],
        operationId: "testSaysoConnection",
        summary: "Test the Sayso connection",
        description: "Reads the version of Sayso with the stored key.",
        access: "install-admin",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(z.object({ ok: z.boolean(), version: z.string().nullable(), error: z.string().nullable() })), 403: errorSchema },
      },
    },
    async (request, reply) => {
      if (!principalOf(request).operatorAdmin) {
        return reply.code(403).send({ error: "only a Linear admin of the setup workspace changes the install settings" });
      }
      const connection = saysoConnectionOf((await dependencies.settings.read()).sayso);
      if (connection === null) return { ok: false, version: null, error: "the Sayso connection needs a URL and a service key" };
      try {
        const { version } = await (dependencies.saysoFor ?? ((stored) => new HttpSaysoClient(stored)))(connection).connection();
        return { ok: true, version: version.slice(0, 100), error: null };
      } catch (error) {
        if (!(error instanceof SaysoError)) throw error;
        return { ok: false, version: null, error: error.message };
      }
    },
  );

  app.get(
    "/admin/workspaces",
    {
      schema: {
        tags: ["workspaces"],
        operationId: "listWorkspaces",
        summary: "List your workspaces",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(z.array(workspaceSchema)) },
      },
    },
    async (request) => {
      const principal = principalOf(request);
      const tenantIds = principal.memberships.map((membership) => membership.tenantId);
      const rows = await dependencies.prisma.tenant.findMany({
        where: { id: { in: tenantIds } },
        include: { installations: true, githubInstallations: true, _count: { select: { products: true } } },
        orderBy: { name: "asc" },
      });
      return rows.map((row) => {
        const installation = row.installations[0] ?? null;
        return {
          tenantId: row.id,
          linearWorkspaceId: row.linearWorkspaceId,
          name: row.name,
          admin: principal.memberships.some((membership) => membership.tenantId === row.id && membership.admin),
          linearInstallation:
            installation === null
              ? null
              : {
                  expiresAt: iso(installation.expiresAt),
                  refreshable: installation.refreshTokenCipher !== null,
                  refusedAt: iso(installation.tokenRefusedAt),
                  scopes: installation.scopes,
                },
          githubInstallations: row.githubInstallations.map((github) => ({
            githubInstallationId: github.githubInstallationId,
            accountLogin: github.accountLogin,
          })),
          productCount: row._count.products,
        };
      });
    },
  );

  app.post(
    "/admin/workspaces/linear-install",
    {
      schema: {
        tags: ["workspaces"],
        operationId: "startLinearInstall",
        summary: "Add a Linear workspace",
        description: "Answers the Linear URL that the browser opens.",
        access: "install-admin",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(z.object({ url: z.string() })), 403: errorSchema, 409: errorSchema },
      },
    },
    async (request, reply) => {
      if (!principalOf(request).operatorAdmin) {
        return reply.code(403).send({ error: "only a Linear admin of the setup workspace installs Factoree in a workspace" });
      }
      const { linear } = await dependencies.settings.read();
      if (linear.clientId === null) return reply.code(409).send({ error: "the install settings hold no Linear client id" });
      return {
        url: linearInstallUrl({
          clientId: linear.clientId,
          redirectUri: linearInstallCallbackUrl(dependencies.publicUrl),
          state: signFlowState(dependencies.masterKey, "workspace"),
        }),
      };
    },
  );

  app.get(
    "/admin/linear-teams",
    {
      schema: {
        tags: ["workspaces"],
        operationId: "listLinearTeams",
        summary: "List the Linear teams",
        security: SESSION_SECURITY,
        querystring: schemaOf(workspaceQuerySchema),
        response: { 200: schemaOf(z.array(linearTeamSchema)), 400: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      return dependencies.listLinearTeams(query.data.linearWorkspaceId);
    },
  );

  app.get(
    "/admin/api-keys",
    {
      schema: {
        tags: ["api-keys"],
        operationId: "listApiKeys",
        summary: "List your API keys",
        description: "Answers the first characters of each key, never the key.",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(z.array(apiKeySchema)) },
      },
    },
    async (request) => {
      const rows = await dependencies.prisma.apikey.findMany({
        where: { referenceId: principalOf(request).userId },
        orderBy: { createdAt: "desc" },
      });
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        start: row.start,
        createdAt: row.createdAt.toISOString(),
        expiresAt: iso(row.expiresAt),
        lastRequest: iso(row.lastRequest),
      }));
    },
  );

  app.post(
    "/admin/api-keys",
    {
      schema: {
        tags: ["api-keys"],
        operationId: "createApiKey",
        summary: "Create an API key",
        description: "Answers the key one time. The key has your access. An API key cannot create an API key.",
        security: SESSION_SECURITY,
        body: schemaOf(createKeySchema),
        response: {
          201: schemaOf(z.object({ id: z.string(), key: z.string(), name: z.string().nullable() })),
          403: errorSchema,
          422: errorSchema,
        },
      },
    },
    async (request, reply) => {
      const principal = principalOf(request);
      // A key acts as the person who made it. A key never makes another key, so a leaked key
      // cannot outlive its own revocation.
      if (principal.apiKeyId !== null) return reply.code(403).send({ error: "an API key cannot create an API key" });
      const body = createKeySchema.safeParse(request.body);
      if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
      const auth = await dependencies.auth.current();
      const created = await auth.api.createApiKey({
        body: {
          name: body.data.name,
          userId: principal.userId,
          ...(body.data.expiresInDays === undefined ? {} : { expiresIn: body.data.expiresInDays * 86_400 }),
        },
      });
      return reply.code(201).send({ id: created.id, key: created.key, name: created.name ?? null });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/admin/api-keys/:id",
    {
      config: { ownData: true },
      schema: {
        tags: ["api-keys"],
        operationId: "revokeApiKey",
        summary: "Revoke an API key",
        description: "You can revoke only your own keys.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        response: { 204: { type: "null" }, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const removed = await dependencies.prisma.apikey.deleteMany({
        where: { id: request.params.id, referenceId: principalOf(request).userId },
      });
      if (removed.count === 0) return reply.code(404).send({ error: "API key not found" });
      return reply.code(204).send();
    },
  );
};
