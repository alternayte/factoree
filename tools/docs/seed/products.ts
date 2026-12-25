// The three products of the demo company, with everything that their product pages hold: agents, policy,
// repositories, secrets, host credentials, registry mappings, and context, signal and error sources.
import { DEFAULT_RISK_CAPS } from "~/domain/refinement/risk.js";
import type { ContextSourceSettings } from "~/domain/context/context-source-configuration.js";
import type { HostCredentialTestState } from "~/domain/products/host-credential-health.js";
import { HOST_CREDENTIAL_SECRET_KIND, hostCredentialSecretName, type HostCredential } from "~/domain/products/host-credentials.js";
import { signalSourceInputSchema } from "~/domain/retro/signal-source.js";
import { PrismaContextSourceConfigurationStore } from "~/persistence/prisma/context-source-configuration.prisma.js";
import { PrismaErrorWatchStore } from "~/persistence/prisma/error-watch.prisma.js";
import { PrismaHostCredentialStore } from "~/persistence/prisma/host-credential.prisma.js";
import { PrismaProductRegistry, PrismaRepositoryRegistry, PrismaSecretStore } from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaRegistryMappingStore } from "~/persistence/prisma/registry-mapping.prisma.js";
import { PrismaSignalSourceStore } from "~/persistence/prisma/retro.prisma.js";
import { DAY, HOUR, MINUTE, ago, at } from "../clock.js";
import { INSTALLATIONS } from "../github-stub.js";
import { sha, uuid } from "../ids.js";
import { PEOPLE, type World } from "./world.js";

export interface DemoProduct {
  id: string;
  name: string;
  teamKey: string;
  /** The row id of each accepted repository, by its full name. */
  repositories: Record<string, string>;
  runner: string;
  /** The model of the implementer. */
  model: string;
}

export interface Products {
  anthology: DemoProduct;
  shop: DemoProduct;
  payments: DemoProduct;
}

export const TEAMS = {
  anthology: { id: uuid("team-fac"), key: "FAC", name: "Anthology" },
  shop: { id: uuid("team-shop"), key: "SHOP", name: "Shop" },
  payments: { id: uuid("team-pay"), key: "PAY", name: "Payments" },
  /** A team with no product, for the new product dialog. */
  warehouse: { id: uuid("team-whs"), key: "WHS", name: "Warehouse" },
} as const;

const registryLogin = (host: string, username: string, redirectHosts: string[]): HostCredential => ({
  kind: "registry",
  host,
  username,
  headerName: null,
  pathPrefix: null,
  realmHost: host,
  realmPath: "/oauth2/token",
  redirectHosts,
  repositories: [],
  githubInstallationId: null,
});

const header = (host: string, headerName: string, pathPrefix: string | null): HostCredential => ({
  ...registryLogin(host, "", []),
  kind: "header",
  username: null,
  headerName,
  pathPrefix,
  realmHost: null,
  realmPath: null,
});

export const seedProducts = async ({ prisma, masterKey, tenantId }: World): Promise<Products> => {
  const products = new PrismaProductRegistry(prisma);
  const registry = new PrismaRepositoryRegistry(prisma);
  const secrets = new PrismaSecretStore(prisma, masterKey);
  const hostCredentials = new PrismaHostCredentialStore(prisma);
  const mappings = new PrismaRegistryMappingStore(prisma);
  const contextSources = new PrismaContextSourceConfigurationStore(prisma);
  const signalSources = new PrismaSignalSourceStore(prisma);
  const errorWatch = new PrismaErrorWatchStore(prisma);

  const create = async (key: "anthology" | "shop" | "payments", autonomy: string, age: number): Promise<string> => {
    const team = TEAMS[key];
    const product = await at(ago(age), () => products.create({ tenantId, slug: key, name: team.name, linearTeamKey: team.key, linearTeamId: team.id }));
    // The id is in the address of the page and in some texts, so each capture takes the same one.
    const { id } = await prisma.product.update({ where: { id: product.id }, data: { id: uuid(`product-${key}`) } });
    await products.activate(tenantId, id, autonomy);
    return id;
  };

  const repository = async (productId: string, fullName: string, membership: "accepted" | "pending", age: number, secretNames: string[] = []): Promise<string> => {
    const installation = fullName.startsWith("acme/") ? INSTALLATIONS.acme : INSTALLATIONS.alternayte;
    const row = await at(ago(age), () =>
      registry.upsert({
        tenantId,
        productId,
        fullName,
        defaultBranch: "main",
        configSha: sha(`${fullName}-config`),
        requestedSecretNames: secretNames,
        linearProjects: [],
        githubInstallationId: installation.id,
        membership: "pending",
      }),
    );
    if (membership === "accepted") {
      await registry.decideMembership({ tenantId, productId, repositoryId: row.id, membership, decidedBy: PEOPLE.ada.name, at: ago(age - 20 * MINUTE) });
    }
    return row.id;
  };

  const context = (productId: string, sourceId: string, endpoint: string, settings: ContextSourceSettings, secretName?: string) =>
    contextSources.put({ tenantId, productId, sourceId, kind: settings.kind, endpoint, settings, ...(secretName === undefined ? {} : { secretName }) });

  // Anthology: one repository, a low-cost model through opencode.
  const anthology = await create("anthology", "L3", 61 * DAY);
  await products.updateSettings(tenantId, anthology, {
    defaultRunner: "opencode",
    model: "deepseek/deepseek-flash",
    models: { setup: "deepseek/deepseek-v4-pro", refuter: "zai/glm-5.4" },
    effort: { refiner: "high", implementer: "max", validator: "low", reviewer: "high", setup: "high" },
    keepTranscripts: true,
    webResearch: true,
    automaticTestReviews: true,
    evidenceRetentionDays: 90,
    maxConcurrentRuns: 3,
    productGoal:
      "Anthology helps one person keep one list of the films, books and games that matter to them.\n\n- A title is in the library in less than 10 seconds.\n- The import of an old list never loses a rating.\n- First improve search and import, then statistics.",
  });
  await at(ago(55 * DAY), () => products.updatePolicy(
    tenantId,
    anthology,
    {
      riskCaps: { ...DEFAULT_RISK_CAPS, "database-migration": "L2" },
      allowedDomains: ["api.themoviedb.org", "image.tmdb.org", "api.igdb.com", "id.twitch.tv"],
      maxRunCostUsd: 2,
      monthlyBudgetUsd: 40,
      checkFilePolicy: "hold",
    },
    PEOPLE.ada.name,
  ));
  const anthologyRepository = await repository(anthology, "alternayte/anthology", "accepted", 60 * DAY, ["TMDB_API_KEY"]);
  await secrets.put(tenantId, anthology, "DEEPSEEK_API_KEY", "demo-value", { kind: "runner_credential" });
  await secrets.put(tenantId, anthology, "ZHIPU_API_KEY", "demo-value", { kind: "runner_credential" });
  await secrets.put(tenantId, anthology, "TMDB_API_KEY", "demo-value", { kind: "test", injectIntoImplementer: true });
  await secrets.put(tenantId, anthology, "SENTRY_TOKEN", "demo-value", { kind: "test" });
  await context(anthology, "anthology-docs", "https://docs.anthology.example/llms.txt", { kind: "llms_txt", authority: "product_documentation", maxPages: 5, maxPageBytes: 262_144 });

  // Shop: two repositories, Claude Code, and the most settings.
  const shop = await create("shop", "L4", 58 * DAY);
  await products.updateSettings(tenantId, shop, {
    defaultRunner: "claude",
    model: "claude-sonnet-5-6",
    models: { implementer: "claude-opus-5-6", validator: "claude-haiku-5-5", refuter: "zai/glm-5.4" },
    runners: { refuter: "opencode" },
    effort: { implementer: "high", refiner: "medium", validator: "low", reviewer: "high" },
    maxConcurrentRuns: 4,
    keepTranscripts: true,
    retroRetentionDays: 60,
    webResearch: true,
    automaticTestReviews: true,
    evidenceRetentionDays: 90,
    reviewAppDenyList: ["dependabot"],
    productGoal:
      "The shop sells home goods in 6 countries. A visitor must reach a paid order with no help.\n\n## Improve first\n\n1. Fewer failed checkouts. The target is under 1% of started payments.\n2. The product list opens in less than 1 second on a phone.\n3. A customer finds an order and its delivery date with no call to support.\n\nDo not propose a new payment method before the first target holds.",
  });
  // Two saves, so that the cap and the budget stand in one order in the list of changes.
  const shopPolicy = {
    riskCaps: { ...DEFAULT_RISK_CAPS, payments: "L3", checkout: "L3", infrastructure: "L1" },
    allowedDomains: ["fonts.gstatic.com", "assets.acme.example", "otel.acme.example"],
    maxRunCostUsd: 12,
    monthlyBudgetUsd: 400,
    checkFilePolicy: "draft",
  } satisfies Parameters<typeof products.updatePolicy>[2];
  await at(ago(55 * DAY), () => products.updatePolicy(tenantId, shop, { ...shopPolicy, monthlyBudgetUsd: null }, PEOPLE.ada.name));
  await at(ago(55 * DAY - MINUTE), () => products.updatePolicy(tenantId, shop, shopPolicy, PEOPLE.ada.name));
  const shopWeb = await repository(shop, "acme/shop-web", "accepted", 57 * DAY, ["PAYMENT_SANDBOX_KEY"]);
  const shopApi = await repository(shop, "acme/shop-api", "accepted", 57 * DAY, ["PAYMENT_SANDBOX_KEY", "SEARCH_API_KEY"]);
  await repository(shop, "acme/storefront-theme", "pending", 3 * HOUR);
  await secrets.put(tenantId, shop, "ANTHROPIC_API_KEY", "demo-value", { kind: "runner_credential" });
  await secrets.put(tenantId, shop, "ZHIPU_API_KEY", "demo-value", { kind: "runner_credential" });
  await secrets.put(tenantId, shop, "PAYMENT_SANDBOX_KEY", "demo-value", { kind: "test", injectIntoImplementer: true });
  await secrets.put(tenantId, shop, "SEARCH_API_KEY", "demo-value", { kind: "test" });
  await secrets.put(tenantId, shop, "SENTRY_TOKEN", "demo-value", { kind: "test" });
  await secrets.put(tenantId, shop, "ANALYTICS_TOKEN", "demo-value", { kind: "test" });
  await secrets.put(tenantId, shop, "HANDBOOK_TOKEN", "demo-value", { kind: "test" });

  const credentials = [
    registryLogin("registry.acme.example", "factoree-pull", ["blobs.acme.example"]),
    header("npm.acme.example", "Authorization", "/acme/"),
    { ...header("github.com", "", null), kind: "github", headerName: null, repositories: ["acme/shop-contracts", "acme/ui-kit"], githubInstallationId: INSTALLATIONS.acme.id },
  ] satisfies HostCredential[];
  const tests: Array<[string, HostCredentialTestState]> = [
    ["registry.acme.example", { result: "accepted", answer: "The registry gave a token for the user factoree-pull", testedAt: ago(74 * MINUTE), refusedAt: null }],
    ["npm.acme.example", { result: "refused", answer: "https://npm.acme.example/acme/ answered 401 Unauthorized", testedAt: ago(74 * MINUTE), refusedAt: ago(7 * HOUR + 14 * MINUTE) }],
    ["github.com", { result: "accepted", answer: "GitHub gave a token that reads both repositories", testedAt: ago(74 * MINUTE), refusedAt: null }],
  ];
  await hostCredentials.replace(tenantId, shop, credentials, new Map(tests));
  for (const { host, kind } of credentials) {
    if (kind !== "github") await secrets.put(tenantId, shop, hostCredentialSecretName(host), "demo-value", { kind: HOST_CREDENTIAL_SECRET_KIND });
  }
  await mappings.replace(tenantId, shop, [
    { kind: "url", source: "https://nexus.corp.acme.example/repository/npm/", target: "https://npm.acme.example/acme/" },
    { kind: "go", source: "git.corp.acme.example/platform", target: "https://goproxy.acme.example" },
  ]);
  await context(shop, "handbook", "https://mcp.handbook.acme.example/mcp", { kind: "mcp", discoverTool: "search_pages", fetchTool: "read_page", allowedTools: ["search_pages", "read_page"], authority: "product_documentation", maxCandidates: 20 }, "HANDBOOK_TOKEN");
  await context(shop, "catalog", "https://backstage.acme.example", { kind: "backstage", primaryComponent: "component:default/shop-web", maxEntities: 50, includeOwnership: true });
  await context(shop, "architecture", "https://github.com/acme/architecture", { kind: "github_repository", ref: "main", paths: ["docs/**/*.md"], authority: ["docs/adr/**"], maxPages: 8, maxPageBytes: 262_144 });
  const signal = (input: unknown) => at(ago(40 * DAY), () => signalSources.create(tenantId, shop, signalSourceInputSchema.parse(input)));
  await signal({
    name: "shop-analytics",
    kind: "analytics",
    endpoint: "https://mcp.analytics.acme.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer {secret:ANALYTICS_TOKEN}" }],
    queries: [
      { name: "checkout-funnel", tool: "query_funnel", arguments: { funnel: "checkout", from: "{since}", to: "{until}" } },
      { name: "search-without-result", tool: "run_query", arguments: { query: "searches_without_result", from: "{since}", limit: 50 } },
    ],
    tickedTools: ["query_funnel", "run_query"],
  });
  await signal({
    name: "sentry",
    kind: "errors",
    endpoint: "https://mcp.sentry.dev/mcp",
    headers: [{ name: "Authorization", value: "Sentry-Bearer {secret:SENTRY_TOKEN}" }],
    queries: [{ name: "new-issues", tool: "search_issues", arguments: { query: "is:unresolved firstSeen:>{since}", limit: 25 } }],
    tickedTools: ["search_issues"],
  });
  await at(ago(35 * DAY), () =>
    errorWatch.createSource(tenantId, shop, {
      name: "Production",
      tool: "sentry",
      settings: { url: "https://acme.sentry.io", organization: "acme" },
      secrets: { token: "SENTRY_TOKEN" },
      environments: ["production"],
      serviceRules: [
        { service: "shop-web", repository: "acme/shop-web" },
        { service: "shop-api", repository: "acme/shop-api" },
      ],
      enabled: true,
    }),
  );

  // Payments: a product with a strict policy, near its monthly budget.
  const payments = await create("payments", "L2", 44 * DAY);
  await products.updateSettings(tenantId, payments, {
    defaultRunner: "claude",
    model: "claude-sonnet-5-6",
    models: { implementer: "claude-opus-5-6" },
    effort: { implementer: "xhigh", reviewer: "high" },
    maxConcurrentRuns: 1,
    repairMaxAttempts: 3,
  });
  await at(ago(55 * DAY), () => products.updatePolicy(tenantId, payments, { riskCaps: { ...DEFAULT_RISK_CAPS }, allowedDomains: ["registry.npmjs.org", "psp-sandbox.example"], maxRunCostUsd: 15, monthlyBudgetUsd: 60, checkFilePolicy: "hold" }, PEOPLE.mina.name));
  const paymentsRepository = await repository(payments, "acme/payments", "accepted", 43 * DAY);
  await secrets.put(tenantId, payments, "ANTHROPIC_API_KEY", "demo-value", { kind: "runner_credential" });

  const demo = (id: string, team: { name: string; key: string }, repositories: Record<string, string>, runner: string, model: string): DemoProduct => ({
    ...{ id, name: team.name, teamKey: team.key },
    ...{ repositories, runner, model },
  });
  return {
    anthology: demo(anthology, TEAMS.anthology, { "alternayte/anthology": anthologyRepository }, "opencode", "deepseek/deepseek-flash"),
    shop: demo(shop, TEAMS.shop, { "acme/shop-web": shopWeb, "acme/shop-api": shopApi }, "claude", "claude-opus-5-6"),
    payments: demo(payments, TEAMS.payments, { "acme/payments": paymentsRepository }, "claude", "claude-opus-5-6"),
  };
};
