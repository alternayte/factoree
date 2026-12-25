import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { AGENT_RUNNERS, modelProblem } from "~/domain/products/agent-settings.js";
import { applyPatch, DEFAULT_KILN_SANDBOX_SIZE, type InstallSettings, type InstallSettingsStore } from "~/domain/settings/install-settings.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { SecretStore } from "~/domain/products/secret-store.js";
import type { LinearTeamLookup } from "~/adapters/linear/team-lookup.js";
import { assertRunnerCredential, RunnerCredentialError } from "~/domain/products/runner-credentials.js";
import {
  buildGitHubAppManifest,
  gitHubAppCreationUrl,
  missingGitHubAccess,
  type ConvertedGitHubApp,
} from "~/adapters/github/app-manifest.js";
import type { GitHubAppCredentials } from "~/adapters/github/app-token-provider.js";
import { linearInstallUrl, type LinearAppGrant } from "~/adapters/linear/linear-app-flows.js";
import type { Logger } from "~/telemetry/logger.js";
import type { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import { PROVIDER_TYPE_LABELS, type SandboxProviderStore } from "~/domain/settings/sandbox-providers.js";
import { buildInfo } from "~/config/build-info.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { errorSchema, schemaOf, SETUP_SECURITY, useSchemasAsDocumentation } from "../openapi.js";
import {
  autonomyLevel,
  costLimit,
  installSettingsUpdateSchema,
  linearInstallCallbackUrl,
  linearSignInCallbackUrl,
  linearTeamSchema,
  productSchema,
  sandboxProviderProblem,
  sandboxProviderUpdateSchema,
  sandboxSettingsProblem,
} from "../admin/schemas.js";
import { checkSetupToken, readFlowState, signFlowState } from "./setup-token.js";

export interface SetupRouteDependencies {
  prisma: FactoreePrismaClient;
  settings: InstallSettingsStore;
  tenants: TenantRegistry;
  products: ProductRegistry;
  secrets: SecretStore;
  linearTeams: LinearTeamLookup;
  publicUrl: string;
  masterKey: string;
  localSandboxAllowed: boolean;
  /** docs/specs/sandbox-provider-spillover.md. The setup step stores the first sandbox provider. */
  sandboxProviders: SandboxProviderStore;
  /** A new provider needs the warm snapshots of every repository. */
  buildAhead?: Pick<BuildAheadTrigger, "afterTemplateChange"> | undefined;
  logger: Logger;
  github: {
    convertManifest: (input: { apiBaseUrl: string; code: string }) => Promise<ConvertedGitHubApp>;
    /**
     * The permissions, the events and the settings page are absent from a reader that does not read
     * them. docs/specs/pr-live-state.md: setup names each permission an installation has not accepted.
     */
    readInstallation: (input: {
      credentials: GitHubAppCredentials;
      installationId: string;
    }) => Promise<{ id: string; accountLogin: string; permissions?: Record<string, string>; events?: string[]; settingsUrl?: string | null } | null>;
  };
  linear: {
    exchangeCode: (input: { clientId: string; clientSecret: string; redirectUri: string; code: string }) => Promise<LinearAppGrant>;
    readOrganization: (accessToken: string) => Promise<{ id: string; name: string; appUserId: string | null }>;
    listTeams: (linearWorkspaceId: string) => Promise<Array<{ id: string; key: string; name: string }>>;
  };
  startInstallationSync: (input: { tenantId: string; githubInstallationId: string }) => Promise<void>;
}

const TAGS = ["setup"];

const stepSchema = z.object({ done: z.boolean() });

const setupStatusSchema = z.object({
  completed: z.boolean(),
  publicUrl: z.string(),
  githubApp: stepSchema.extend({
    appSlug: z.string().nullable(),
    installUrl: z.string().nullable(),
    baseUrl: z.string(),
    apiBaseUrl: z.string(),
  }),
  linearApp: stepSchema.extend({
    clientId: z.string().nullable(),
    webhookUrl: z.string(),
    installCallbackUrl: z.string(),
    signInCallbackUrl: z.string(),
  }),
  linearInstall: stepSchema.extend({
    workspaceName: z.string().nullable(),
    linearWorkspaceId: z.string().nullable(),
    existing: z.array(z.object({ tenantId: z.string(), workspaceName: z.string() })),
  }),
  githubInstall: stepSchema.extend({
    accounts: z.array(z.string()),
    /**
     * docs/specs/pr-live-state.md, DI-21.406. Each installation that has not accepted a permission the
     * App asks for, such as `checks: write`, with its settings page, where an owner accepts it.
     */
    lacking: z.array(z.object({ accountLogin: z.string(), settingsUrl: z.string().nullable(), missingPermissions: z.array(z.string()) })),
  }),
  sandbox: stepSchema.extend({
    provider: z.string().nullable(),
    localAllowed: z.boolean(),
    /** The sandbox image this release pins. Null in a build from a checkout, where Kiln needs an image. */
    pinnedImage: z.string().nullable(),
    /** docs/specs/kiln-sandbox-size.md. The Kiln sandbox size that an empty field keeps. */
    defaultSize: z.object({ vcpus: z.number(), memoryMb: z.number() }),
  }),
  product: stepSchema.extend({ slugs: z.array(z.string()) }),
});

type SetupStatus = z.infer<typeof setupStatusSchema>;

const manifestSchema = z
  .object({
    name: z.string().min(1).max(34),
    /** The organization that owns the App. Null means the account of the person who creates it. */
    organization: z.string().min(1).nullable(),
    githubBaseUrl: z.string().url().optional(),
    githubApiBaseUrl: z.string().url().optional(),
  })
  .strict();

const conversionSchema = z.object({ code: z.string().min(1), state: z.string().min(1) }).strict();

const linearAppSchema = z
  .object({ clientId: z.string().min(1), clientSecret: z.string().min(1), webhookSecret: z.string().min(1) })
  .strict();

const adoptSchema = z.object({ tenantId: z.string().uuid() }).strict();

const installationSchema = z.object({ installationId: z.string().regex(/^\d+$/) }).strict();

/**
 * docs/specs/sandbox-provider-spillover.md. The setup step names the first sandbox provider and the
 * image settings of the install. More providers are added in Settings > Install.
 */
const sandboxSchema = installSettingsUpdateSchema.shape.sandbox
  .unwrap()
  .extend({
    provider: sandboxProviderUpdateSchema.shape.type.unwrap(),
    url: sandboxProviderUpdateSchema.shape.url.unwrap(),
    apiKey: z.string().min(1),
    maxLive: sandboxProviderUpdateSchema.shape.maxLive.unwrap(),
    vcpus: sandboxProviderUpdateSchema.shape.vcpus.unwrap(),
    memoryMb: sandboxProviderUpdateSchema.shape.memoryMb.unwrap(),
  })
  .partial()
  .required({ provider: true })
  .strict();

const productBodySchema = z
  .object({
    linearTeamKey: z.string().min(1),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be lower case letters, digits and dashes"),
    name: z.string().min(1),
    defaultAutonomy: autonomyLevel,
    /** docs/specs/claude-code-runner.md. The default runner of the Product. */
    runner: z.enum(AGENT_RUNNERS).default("opencode"),
    model: z.string().trim().min(1).nullable(),
    /** The environment variable the coding agent reads, for example DEEPSEEK_API_KEY. */
    modelKeyName: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
    modelKeyValue: z.string().min(1).optional(),
    /**
     * docs/specs/cost-limits.md. The cost cap of one run and the budget of one UTC month, in USD. The
     * setup page proposes both for the first product; null or absent sets none.
     */
    maxRunCostUsd: costLimit.optional(),
    monthlyBudgetUsd: costLimit.optional(),
  })
  .strict()
  .refine((value) => (value.modelKeyName === undefined) === (value.modelKeyValue === undefined), {
    message: "the model key name and its value go together",
    path: ["modelKeyValue"],
  })
  .superRefine((value, context) => {
    const problem = value.model === null ? null : modelProblem(value.runner, value.model);
    if (problem !== null) context.addIssue({ code: "custom", message: problem, path: ["model"] });
  });

const githubAppDone = (settings: InstallSettings): boolean =>
  settings.github.appId !== null && settings.github.privateKey !== null && settings.github.webhookSecret !== null;

const linearAppDone = (settings: InstallSettings): boolean =>
  settings.linear.clientId !== null && settings.linear.clientSecret !== null && settings.linear.webhookSecret !== null;

const bearerOf = (request: FastifyRequest): string | null => {
  const header = request.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
};

/**
 * docs/specs/release-0-1-0.md. The setup of a new install, guarded by the one-time setup token
 * from the API log until setup ends. Steps: the GitHub App through the manifest flow, the Linear
 * OAuth app and its install, the GitHub App install, the sandbox provider, the first Product.
 */
export const registerSetupRoutes = (app: FastifyInstance, dependencies: SetupRouteDependencies): void => {
  useSchemasAsDocumentation(app);
  /** The tenant of the Linear workspace that setup installed the app in. */
  const operatorTenant = async (settings: InstallSettings) =>
    settings.operatorTenantId === null
      ? null
      : await dependencies.prisma.tenant.findUnique({ where: { id: settings.operatorTenantId } });

  /**
   * docs/specs/pr-live-state.md, DI-21.406. The installations that have not accepted a permission
   * the manifest asks for. A failed read names nothing: setup must not stop on it.
   */
  const lackingAccess = async (settings: InstallSettings, accounts: ReadonlyArray<{ githubInstallationId: string; accountLogin: string }>) => {
    const { appId, privateKey, apiBaseUrl } = settings.github;
    if (appId === null || privateKey === null) return [];
    type Lacking = { accountLogin: string; settingsUrl: string | null; missingPermissions: string[] };
    const read = await Promise.all(
      accounts.map(async (account): Promise<Lacking | null> => {
        try {
          const installation = await dependencies.github.readInstallation({ credentials: { appId, privateKey, apiBaseUrl }, installationId: account.githubInstallationId });
          if (installation?.permissions === undefined) return null;
          const missing = missingGitHubAccess({ permissions: installation.permissions, events: installation.events ?? [] }).permissions;
          if (missing.length === 0) return null;
          return {
            accountLogin: installation.accountLogin,
            settingsUrl: installation.settingsUrl ?? null,
            missingPermissions: missing.map((permission) => `${permission.name}: ${permission.required}${permission.granted === null ? "" : ` (has ${permission.granted})`}`),
          };
        } catch (error) {
          dependencies.logger.warn("setup could not read the permissions of a GitHub installation", { github_installation_id: account.githubInstallationId, error: String(error), step: "setup" });
          return null;
        }
      }),
    );
    return read.filter((entry): entry is Lacking => entry !== null);
  };

  const status = async (): Promise<SetupStatus> => {
    const settings = await dependencies.settings.read();
    // docs/specs/sandbox-provider-spillover.md. The step shows the first provider of the list.
    const first = (await dependencies.sandboxProviders.list())[0];
    const tenant = await operatorTenant(settings);
    const githubAccounts =
      tenant === null
        ? []
        : await dependencies.prisma.gitHubInstallation.findMany({ where: { tenantId: tenant.id } });
    const products = tenant === null ? [] : await dependencies.products.list(tenant.id);
    // A workspace that holds the app from before setup cannot install it again without an
    // uninstall, so setup offers its stored installation instead.
    const existing =
      tenant === null
        ? await dependencies.prisma.tenant.findMany({
            where: { installations: { some: {} } },
            select: { id: true, name: true },
            orderBy: { createdAt: "asc" },
          })
        : [];
    const { publicUrl } = dependencies;
    return {
      completed: settings.setupCompletedAt !== null,
      publicUrl,
      githubApp: {
        done: githubAppDone(settings),
        appSlug: settings.github.appSlug,
        installUrl:
          settings.github.appSlug === null
            ? null
            : `${settings.github.baseUrl.replace(/\/+$/, "")}/apps/${settings.github.appSlug}/installations/new`,
        baseUrl: settings.github.baseUrl,
        apiBaseUrl: settings.github.apiBaseUrl,
      },
      linearApp: {
        done: linearAppDone(settings),
        clientId: settings.linear.clientId,
        webhookUrl: `${publicUrl}/webhooks/linear`,
        installCallbackUrl: linearInstallCallbackUrl(publicUrl),
        signInCallbackUrl: linearSignInCallbackUrl(publicUrl),
      },
      linearInstall: {
        done: tenant !== null,
        workspaceName: tenant?.name ?? null,
        linearWorkspaceId: tenant?.linearWorkspaceId ?? null,
        existing: existing.map((candidate) => ({ tenantId: candidate.id, workspaceName: candidate.name })),
      },
      githubInstall: {
        done: githubAccounts.length > 0,
        accounts: githubAccounts.map((github) => github.accountLogin),
        lacking: await lackingAccess(settings, githubAccounts),
      },
      sandbox: {
        done:
          first !== undefined &&
          sandboxSettingsProblem(settings.sandbox) === null &&
          sandboxProviderProblem(first, settings.sandbox.image, dependencies.localSandboxAllowed) === null,
        provider: first?.type ?? null,
        localAllowed: dependencies.localSandboxAllowed,
        pinnedImage: buildInfo.sandboxImageDefault,
        defaultSize: DEFAULT_KILN_SANDBOX_SIZE,
      },
      product: { done: products.length > 0, slugs: products.map((product) => product.slug) },
    };
  };

  app.get(
    "/api/setup/state",
    {
      schema: {
        tags: TAGS,
        operationId: "getSetupState",
        summary: "Read the setup state",
        description: "Answers only whether setup is complete.",
        response: { 200: schemaOf(z.object({ completed: z.boolean() })) },
      },
    },
    async () => ({ completed: (await dependencies.settings.read()).setupCompletedAt !== null }),
  );

  // The Linear install grant returns here. A setup token holder or an admin started it, and the
  // signed state proves which. The browser follows a redirect, so this route answers with one.
  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    "/api/linear/callback",
    async (request, reply) => {
      const purpose = readFlowState(dependencies.masterKey, request.query.state ?? "");
      const back = purpose === "workspace" ? "/workspaces" : "/setup";
      if (purpose === null) return reply.code(400).send({ error: "the state of this Linear callback is not valid" });
      if (request.query.error !== undefined || request.query.code === undefined) {
        return reply.redirect(`${back}?linearError=${encodeURIComponent(request.query.error ?? "no_code")}`);
      }
      const settings = await dependencies.settings.read();
      if (purpose === "setup" && settings.setupCompletedAt !== null) {
        return reply.code(410).send({ error: "setup is complete" });
      }
      if (settings.linear.clientId === null || settings.linear.clientSecret === null) {
        return reply.code(409).send({ error: "the install settings hold no Linear client credentials" });
      }
      try {
        const grant = await dependencies.linear.exchangeCode({
          clientId: settings.linear.clientId,
          clientSecret: settings.linear.clientSecret,
          redirectUri: linearInstallCallbackUrl(dependencies.publicUrl),
          code: request.query.code,
        });
        const organization = await dependencies.linear.readOrganization(grant.accessToken);
        const tenant = await dependencies.tenants.putInstallation({
          linearWorkspaceId: organization.id,
          workspaceName: organization.name,
          accessToken: grant.accessToken,
          scopes: grant.scopes,
          ...(grant.refreshToken === null ? {} : { refreshToken: grant.refreshToken }),
          ...(grant.expiresIn === null ? {} : { expiresAt: new Date(Date.now() + grant.expiresIn * 1_000) }),
          ...(organization.appUserId === null ? {} : { appUserId: organization.appUserId }),
        });
        if (purpose === "setup") await dependencies.settings.update({ operatorTenantId: tenant.id });
        dependencies.logger.info("Linear app installed", { linear_workspace_id: organization.id, step: "setup" });
        return reply.redirect(back);
      } catch (error) {
        dependencies.logger.error("the Linear app install failed", { error: String(error), step: "setup" });
        return reply.redirect(`${back}?linearError=install_failed`);
      }
    },
  );

  void app.register((scope) => {
    scope.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
      const check = await checkSetupToken(dependencies.settings, bearerOf(request));
      if (check === "setup_complete") return reply.code(410).send({ error: "setup is complete" });
      if (check === "invalid") return reply.code(401).send({ error: "the setup token is not valid" });
    });

    scope.get(
      "/api/setup/status",
      {
        schema: {
          tags: TAGS,
          operationId: "getSetupStatus",
          summary: "Read the setup steps",
          description: "Answers each step of setup and whether it is done.",
          security: SETUP_SECURITY,
          response: { 200: schemaOf(setupStatusSchema), 401: errorSchema, 410: errorSchema },
        },
      },
      status,
    );

    scope.post(
      "/api/setup/github/manifest",
      {
        schema: {
          tags: TAGS,
          operationId: "createGitHubAppManifest",
          summary: "Create the GitHub App manifest",
          description: "Stores the GitHub URLs. Answers the manifest, and the GitHub page to which the browser posts it.",
          security: SETUP_SECURITY,
          body: schemaOf(manifestSchema),
          response: {
            200: schemaOf(z.object({ postUrl: z.string(), manifest: z.string() })),
            401: errorSchema,
            422: errorSchema,
          },
        },
      },
      async (request, reply) => {
        const body = manifestSchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        const settings = await dependencies.settings.update({
          github: {
            ...(body.data.githubBaseUrl === undefined ? {} : { baseUrl: body.data.githubBaseUrl }),
            ...(body.data.githubApiBaseUrl === undefined ? {} : { apiBaseUrl: body.data.githubApiBaseUrl }),
          },
        });
        const manifest = buildGitHubAppManifest({ publicUrl: dependencies.publicUrl, name: body.data.name });
        return {
          postUrl: gitHubAppCreationUrl({
            githubBaseUrl: settings.github.baseUrl,
            organization: body.data.organization,
            state: signFlowState(dependencies.masterKey, "setup"),
          }),
          manifest: JSON.stringify(manifest),
        };
      },
    );

    scope.post(
      "/api/setup/github/conversion",
      {
        schema: {
          tags: TAGS,
          operationId: "convertGitHubAppManifest",
          summary: "Store the new GitHub App",
          description: "Exchanges the code from GitHub for the identity and the keys of the App, and stores them.",
          security: SETUP_SECURITY,
          body: schemaOf(conversionSchema),
          response: { 200: schemaOf(setupStatusSchema), 400: errorSchema, 401: errorSchema, 502: errorSchema },
        },
      },
      async (request, reply) => {
        const body = conversionSchema.safeParse(request.body);
        if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
        if (readFlowState(dependencies.masterKey, body.data.state) !== "setup") {
          return reply.code(400).send({ error: "the state GitHub returned is not one this setup issued" });
        }
        const settings = await dependencies.settings.read();
        let app: ConvertedGitHubApp;
        try {
          app = await dependencies.github.convertManifest({ apiBaseUrl: settings.github.apiBaseUrl, code: body.data.code });
        } catch (error) {
          return reply.code(502).send({ error: (error as Error).message });
        }
        await dependencies.settings.update({
          github: {
            appId: app.appId,
            appSlug: app.slug,
            clientId: app.clientId,
            clientSecret: app.clientSecret,
            privateKey: app.privateKey,
            webhookSecret: app.webhookSecret,
          },
        });
        dependencies.logger.info("GitHub App created", { github_app_id: app.appId, step: "setup" });
        return status();
      },
    );

    scope.put(
      "/api/setup/linear",
      {
        schema: {
          tags: TAGS,
          operationId: "putLinearApp",
          summary: "Store the Linear app credentials",
          security: SETUP_SECURITY,
          body: schemaOf(linearAppSchema),
          response: { 200: schemaOf(setupStatusSchema), 401: errorSchema, 422: errorSchema },
        },
      },
      async (request, reply) => {
        const body = linearAppSchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        await dependencies.settings.update({ linear: body.data });
        return status();
      },
    );

    scope.post(
      "/api/setup/linear/install",
      {
        schema: {
          tags: TAGS,
          operationId: "startSetupLinearInstall",
          summary: "Start the Linear app installation",
          description: "Answers the Linear URL that the browser opens.",
          security: SETUP_SECURITY,
          response: { 200: schemaOf(z.object({ url: z.string() })), 401: errorSchema, 409: errorSchema },
        },
      },
      async (_request, reply) => {
        const settings = await dependencies.settings.read();
        if (!linearAppDone(settings) || settings.linear.clientId === null) {
          return reply.code(409).send({ error: "store the Linear app credentials first" });
        }
        return {
          url: linearInstallUrl({
            clientId: settings.linear.clientId,
            redirectUri: linearInstallCallbackUrl(dependencies.publicUrl),
            state: signFlowState(dependencies.masterKey, "setup"),
          }),
        };
      },
    );

    scope.post(
      "/api/setup/linear/adopt",
      {
        schema: {
          tags: TAGS,
          operationId: "adoptSetupLinearInstall",
          summary: "Use a stored Linear installation",
          description: "Reads the teams with the stored token first. It also unbinds each GitHub installation that belongs to a different App.",
          security: SETUP_SECURITY,
          body: schemaOf(adoptSchema),
          response: { 200: schemaOf(setupStatusSchema), 401: errorSchema, 404: errorSchema, 422: errorSchema },
        },
      },
      async (request, reply) => {
        const body = adoptSchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        const tenant = await dependencies.prisma.tenant.findFirst({
          where: { id: body.data.tenantId, installations: { some: {} } },
        });
        if (tenant === null) return reply.code(404).send({ error: "no stored Linear installation for this workspace" });
        // A team read with the stored token proves the installation still works.
        try {
          await dependencies.linear.listTeams(tenant.linearWorkspaceId);
        } catch (error) {
          dependencies.logger.warn("the stored Linear installation does not work", { error: String(error), step: "setup" });
          return reply.code(422).send({ error: "the stored Linear token no longer works. Install the app again" });
        }
        // The stored workspace can hold installations of an App from before setup. A token request
        // for one fails with this App's key, so only installations of this App stay bound.
        const settings = await dependencies.settings.read();
        if (settings.github.appId !== null && settings.github.privateKey !== null) {
          const credentials = {
            appId: settings.github.appId,
            privateKey: settings.github.privateKey,
            apiBaseUrl: settings.github.apiBaseUrl,
          };
          const bound = await dependencies.prisma.gitHubInstallation.findMany({ where: { tenantId: tenant.id } });
          for (const installation of bound) {
            const current = await dependencies.github.readInstallation({
              credentials,
              installationId: installation.githubInstallationId,
            });
            if (current !== null) continue;
            await dependencies.prisma.gitHubInstallation.delete({ where: { id: installation.id } });
            dependencies.logger.info("a GitHub installation of another App is unbound", {
              github_installation_id: installation.githubInstallationId,
              step: "setup",
            });
          }
        }
        await dependencies.settings.update({ operatorTenantId: tenant.id });
        dependencies.logger.info("Linear installation adopted", { linear_workspace_id: tenant.linearWorkspaceId, step: "setup" });
        return status();
      },
    );

    scope.post(
      "/api/setup/github/installation",
      {
        schema: {
          tags: TAGS,
          operationId: "bindGitHubInstallation",
          summary: "Bind a GitHub App installation",
          description: "Asks GitHub to confirm the installation. Then it starts the discovery of its repositories.",
          security: SETUP_SECURITY,
          body: schemaOf(installationSchema),
          response: {
            200: schemaOf(setupStatusSchema),
            401: errorSchema,
            404: errorSchema,
            409: errorSchema,
            422: errorSchema,
          },
        },
      },
      async (request, reply) => {
        const body = installationSchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        const settings = await dependencies.settings.read();
        if (settings.operatorTenantId === null) return reply.code(409).send({ error: "install the Linear app first" });
        if (!githubAppDone(settings) || settings.github.appId === null || settings.github.privateKey === null) {
          return reply.code(409).send({ error: "create the GitHub App first" });
        }
        // The id arrives from the browser, so GitHub must confirm it is an installation of this App.
        const installation = await dependencies.github.readInstallation({
          credentials: {
            appId: settings.github.appId,
            privateKey: settings.github.privateKey,
            apiBaseUrl: settings.github.apiBaseUrl,
          },
          installationId: body.data.installationId,
        });
        if (installation === null) return reply.code(404).send({ error: "GitHub reports no such installation of this App" });
        const outcome = await dependencies.tenants.putGitHubInstallation(
          settings.operatorTenantId,
          installation.id,
          installation.accountLogin,
        );
        if (outcome === "held_by_another_tenant") {
          return reply.code(409).send({ error: "the installation is bound to another tenant" });
        }
        await dependencies.startInstallationSync({
          tenantId: settings.operatorTenantId,
          githubInstallationId: installation.id,
        });
        return status();
      },
    );

    scope.put(
      "/api/setup/sandbox",
      {
        schema: {
          tags: TAGS,
          operationId: "putSandbox",
          summary: "Store the first sandbox provider",
          description: "Creates or changes the first provider and starts new warm snapshots.",
          security: SETUP_SECURITY,
          body: schemaOf(sandboxSchema),
          response: { 200: schemaOf(setupStatusSchema), 401: errorSchema, 422: errorSchema },
        },
      },
      async (request, reply) => {
        const body = sandboxSchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        const { provider: type, url, apiKey, maxLive, vcpus, memoryMb, ...image } = body.data;
        const current = await dependencies.settings.read();
        const sandbox = applyPatch(current.sandbox, image);
        const imageProblem = sandboxSettingsProblem(sandbox);
        if (imageProblem !== null) return reply.code(422).send({ error: imageProblem });
        // The first provider of the list, when it has the type the step names, takes the change.
        // Another type adds a new first provider. Empty fields keep the stored values.
        const first = (await dependencies.sandboxProviders.list())[0];
        const same = first !== undefined && first.type === type ? first : undefined;
        const local = type === "local";
        const next = {
          name: same?.name ?? PROVIDER_TYPE_LABELS[type],
          type,
          url: local ? null : url === undefined ? (same?.url ?? null) : url,
          apiKey: local ? null : (apiKey ?? same?.apiKey ?? null),
          maxLive: maxLive === undefined ? (same?.maxLive ?? null) : maxLive,
          vcpus: vcpus === undefined ? (same?.vcpus ?? null) : vcpus,
          memoryMb: memoryMb === undefined ? (same?.memoryMb ?? null) : memoryMb,
          // docs/specs/sandbox-memory-and-size.md. Settings > Install sets the budget and the maximum.
          memoryBudgetMb: same?.memoryBudgetMb ?? null,
          maxVcpus: same?.maxVcpus ?? null,
          maxMemoryMb: same?.maxMemoryMb ?? null,
          priority: first?.priority ?? 1,
          enabled: true,
        };
        const problem = sandboxProviderProblem(next, sandbox.image, dependencies.localSandboxAllowed);
        if (problem !== null) return reply.code(422).send({ error: problem });
        await dependencies.settings.update({ sandbox: image });
        if (same === undefined) await dependencies.sandboxProviders.create(next);
        else await dependencies.sandboxProviders.update(same.id, next);
        await dependencies.buildAhead?.afterTemplateChange();
        return status();
      },
    );

    scope.get(
      "/api/setup/linear-teams",
      {
        schema: {
          tags: TAGS,
          operationId: "listSetupLinearTeams",
          summary: "List the Linear teams for setup",
          security: SETUP_SECURITY,
          response: { 200: schemaOf(z.array(linearTeamSchema)), 401: errorSchema, 409: errorSchema },
        },
      },
      async (_request, reply) => {
        const tenant = await operatorTenant(await dependencies.settings.read());
        if (tenant === null) return reply.code(409).send({ error: "install the Linear app first" });
        return dependencies.linear.listTeams(tenant.linearWorkspaceId);
      },
    );

    scope.post(
      "/api/setup/product",
      {
        schema: {
          tags: TAGS,
          operationId: "createSetupProduct",
          summary: "Create the first product",
          description: "Creates and activates the product, and stores its model key.",
          security: SETUP_SECURITY,
          body: schemaOf(productBodySchema),
          response: {
            201: schemaOf(productSchema),
            401: errorSchema,
            404: errorSchema,
            409: errorSchema,
            422: errorSchema,
          },
        },
      },
      async (request, reply) => {
        const body = productBodySchema.safeParse(request.body);
        if (!body.success) return reply.code(422).send({ error: body.error.flatten() });
        const tenant = await operatorTenant(await dependencies.settings.read());
        if (tenant === null) return reply.code(409).send({ error: "install the Linear app first" });
        if (body.data.modelKeyName !== undefined && body.data.modelKeyValue !== undefined) {
          try {
            assertRunnerCredential(body.data.modelKeyName, body.data.modelKeyValue);
          } catch (error) {
            if (error instanceof RunnerCredentialError) return reply.code(422).send({ error: error.message });
            throw error;
          }
        }
        const team = await dependencies.linearTeams.resolveTeamKey(tenant.id, body.data.linearTeamKey);
        if (team === null) {
          return reply.code(404).send({ error: `Linear reports no team for the key "${body.data.linearTeamKey}".` });
        }
        let product;
        try {
          product = await dependencies.products.create({
            tenantId: tenant.id,
            slug: body.data.slug,
            name: body.data.name,
            linearTeamKey: team.key,
            linearTeamId: team.id,
          });
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return reply.code(409).send({ error: "a Product already holds this slug or this Linear team" });
          }
          throw error;
        }
        if (body.data.modelKeyName !== undefined && body.data.modelKeyValue !== undefined) {
          await dependencies.secrets.put(tenant.id, product.id, body.data.modelKeyName, body.data.modelKeyValue, {
            kind: "runner_credential",
          });
        }
        await dependencies.products.updateSettings(tenant.id, product.id, {
          defaultRunner: body.data.runner,
          model: body.data.model,
        });
        await dependencies.products.updatePolicy(
          tenant.id,
          product.id,
          {
            defaultAutonomy: body.data.defaultAutonomy,
            ...(body.data.maxRunCostUsd === undefined ? {} : { maxRunCostUsd: body.data.maxRunCostUsd }),
            ...(body.data.monthlyBudgetUsd === undefined ? {} : { monthlyBudgetUsd: body.data.monthlyBudgetUsd }),
          },
          "setup",
        );
        const activated = await dependencies.products.activate(tenant.id, product.id, body.data.defaultAutonomy);
        return reply.code(201).send(activated ?? product);
      },
    );

    scope.post(
      "/api/setup/complete",
      {
        schema: {
          tags: TAGS,
          operationId: "completeSetup",
          summary: "Complete the setup",
          description: "Refuses while a step is not done. After it, the setup token opens nothing.",
          security: SETUP_SECURITY,
          response: { 200: schemaOf(setupStatusSchema), 401: errorSchema, 409: errorSchema },
        },
      },
      async (_request, reply) => {
        const current = await status();
        const open = (["githubApp", "linearApp", "linearInstall", "githubInstall", "sandbox", "product"] as const).filter(
          (step) => !current[step].done,
        );
        if (open.length > 0) return reply.code(409).send({ error: `these setup steps are not done: ${open.join(", ")}` });
        await dependencies.settings.completeSetup(new Date());
        dependencies.logger.info("setup completed", { step: "setup" });
        return { ...current, completed: true };
      },
    );
  });
};
