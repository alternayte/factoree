import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DiscoveredRepository } from "~/adapters/github/repository-discovery-client.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { RepositoryRecord, RepositoryRegistry } from "~/domain/products/repository-registry.js";
import type { BuildAheadTrigger } from "~/domain/runs/build-ahead.js";
import { validateRegistryMappings, type RegistryMapping } from "~/domain/products/registry-mappings.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { AppChangeIssueStore } from "~/domain/setup/app-change-issues.js";
import { setupWorkflowId, type RepositorySetupRecord, type RepositorySetupStore } from "~/domain/setup/repository-setup.js";
import { renderSetupReport } from "~/domain/setup/setup-report.js";
import { uncoveredDerivedHosts, type DerivedHost, type DerivedHostCoverage } from "~/domain/setup/derived-hosts.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";
import type { RunEventStore } from "~/domain/diagnostics/run-event.js";
import { setupDiagnosisOf } from "~/domain/diagnostics/diagnosis.js";
import { diagnosisSchema, eventsQuerySchema, runEventPageSchema, toDiagnosisJson, toEventJson } from "./run-events.schemas.js";
import { isMember } from "~/domain/products/membership.js";

export interface RepositorySetupRouteDependencies {
  products: ProductRegistry;
  tenants: TenantRegistry;
  setups: RepositorySetupStore;
  /** docs/specs/run-diagnostics.md. The run events of each setup run. */
  events: RunEventStore;
  /** docs/specs/setup-speed-and-history.md. The app-change issues the setup history links. */
  appChangeIssues?: Pick<AppChangeIssueStore, "listForRepository"> | undefined;
  /** Every repository of the tenant, registered to any product. */
  registeredRepositories: (tenantId: string) => Promise<RepositoryRecord[]>;
  /** docs/specs/repository-membership.md. Records an admin decision on a claim. */
  repositories: Pick<RepositoryRegistry, "decideMembership">;
  /** docs/specs/repository-membership.md. An accepted repository builds its warm snapshot ahead. */
  buildAhead?: Pick<BuildAheadTrigger, "afterAccept"> | undefined;
  /** The display name of the admin who decides. */
  userName: (userId: string) => Promise<string | null>;
  /** The GitHub App installations of the tenant. */
  installations: (tenantId: string) => Promise<string[]>;
  listInstallationRepositories: (installationId: string) => Promise<DiscoveredRepository[]>;
  /** Starts the setup workflow. False when one already runs for the repository. */
  startSetup: (input: { setupId: string; workflowId: string }) => Promise<boolean>;
  /**
   * docs/specs/sandbox-provider-spillover.md. The failed build-ahead of each repository of the
   * tenant, per sandbox provider, keyed by the repository full name.
   */
  buildAheadFailures?: ((tenantId: string) => Promise<Map<string, BuildAheadFailureView[]>>) | undefined;
  /**
   * docs/specs/private-stack-onboarding.md. The derived hosts of a repository at the head of its
   * default branch, read through the GitHub App. Absent means the server reads none.
   */
  derivedHosts?: ((fullName: string, githubInstallationId: string, mappings: readonly RegistryMapping[]) => Promise<DerivedHost[]>) | undefined;
  /** docs/specs/private-stack-onboarding.md. What already covers a derived host of the product. */
  derivedHostCoverage?: ((tenantId: string, productId: string) => Promise<DerivedHostCoverage>) | undefined;
}

export interface BuildAheadFailureView {
  provider: string;
  reason: string;
  failedAt: string;
}

const workspaceQuery = z.object({ linearWorkspaceId: z.string().min(1) });

const derivedHostSchema = z.object({
  host: z.string(),
  source: z.string(),
  kind: z.enum(["registry", "git"]),
  /** For a git dependency on github.com: the repository it clones. */
  repository: z.string().optional(),
});

const setupSchema = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "proposed", "partial", "failed", "merged", "unchanged", "closed"]),
  pullRequestUrl: z.string().nullable(),
  failureMessage: z.string().nullable(),
  /** The setup report in Markdown, as the pull request body holds it. */
  report: z.string().nullable(),
  /** The hosts outside the ecosystem host list that the setup sandbox was denied. */
  deniedHosts: z.array(z.string()),
  /** docs/specs/private-stack-onboarding.md. The derived hosts nothing covered when the proof ran. */
  derivedHosts: z.array(derivedHostSchema),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  /** docs/specs/setup-speed-and-history.md. The setup a skipped setup copied, or null. */
  skippedFromSetupId: z.string().nullable(),
});

/** docs/specs/setup-speed-and-history.md. One setup in the setup history of a repository. */
const setupHistoryEntrySchema = setupSchema.extend({
  /** docs/specs/run-diagnostics.md. How a failed or partial setup ended and its newest fault. */
  diagnosis: diagnosisSchema,
  workflowId: z.string(),
  /** Every setup of a repository shares the workflow id. Null for a setup from before the setup history. */
  temporalRunId: z.string().nullable(),
  /** Whether the session sandbox started from the warm snapshot. Null when no session ran. */
  warm: z.boolean().nullable(),
  proofMs: z.number().nullable(),
  /** docs/specs/private-stack-onboarding.md. The time of the warm proof, or null when none ran. */
  warmProofMs: z.number().nullable(),
  session: z
    .object({
      runner: z.string(),
      model: z.string().nullable(),
      outcome: z.string(),
      durationMs: z.number(),
      tokens: z.number().nullable(),
      costUsd: z.number().nullable(),
      turns: z.number().nullable(),
      modelMs: z.number().nullable(),
      toolMs: z.number().nullable(),
    })
    .nullable(),
  appChangeIssues: z.array(
    z.object({
      identifier: z.string(),
      url: z.string().nullable(),
      changes: z.array(z.string()),
      outcome: z.enum(["merged", "not_merged"]).nullable(),
    }),
  ),
});

const historyQuery = workspaceQuery.extend({ repository: z.string().min(1).regex(/^[^/\s]+\/[^/\s]+$/) });

const repositorySetupSchema = z.object({
  fullName: z.string(),
  githubInstallationId: z.string(),
  /** True when this product already owns the repository through its config. */
  registered: z.boolean(),
  /** Why a build-ahead marked the repository for setup, or null. */
  needsSetupReason: z.string().nullable(),
  /**
   * docs/specs/repository-membership.md. The claim of a registered repository on this product, or
   * null when the repository claims no product here.
   */
  membership: z
    .object({
      repositoryId: z.string(),
      state: z.enum(["pending", "accepted", "rejected"]),
      decidedBy: z.string().nullable(),
      decidedAt: z.string().nullable(),
      /** The secret names the configuration asks for in `secrets.require`. */
      requestedSecretNames: z.array(z.string()),
      /** The commit of `.factoree/config.yaml` that discovery last read. */
      configSha: z.string(),
    })
    .nullable(),
  /**
   * docs/specs/sandbox-provider-spillover.md. The sandbox providers where the last build-ahead of the
   * repository failed. Runs of the repository go to another provider while one is left.
   */
  buildAheadFailures: z.array(z.object({ provider: z.string(), reason: z.string(), failedAt: z.string() })),
  setup: setupSchema.nullable(),
});

const startSchema = z.object({
  linearWorkspaceId: z.string().min(1),
  repositories: z.array(z.string().min(1).regex(/^[^/\s]+\/[^/\s]+$/)).min(1).max(50),
  /** docs/specs/openspec.md. The setup proposes OpenSpec with the Factoree schema. */
  openSpec: z.boolean().optional(),
});

const ACTIVE: ReadonlyArray<RepositorySetupRecord["status"]> = ["queued", "running"];

const membershipOf = (repository: RepositoryRecord): NonNullable<z.infer<typeof repositorySetupSchema>["membership"]> => ({
  repositoryId: repository.id,
  state: repository.membership,
  decidedBy: repository.membershipDecidedBy,
  decidedAt: repository.membershipDecidedAt?.toISOString() ?? null,
  requestedSecretNames: repository.requestedSecretNames,
  configSha: repository.configSha,
});

const decisionSchema = z.object({
  linearWorkspaceId: z.string().min(1),
  decision: z.enum(["accept", "reject"]),
});

const toSetup = (setup: RepositorySetupRecord): z.infer<typeof setupSchema> => ({
  id: setup.id,
  status: setup.status,
  pullRequestUrl: setup.pullRequestUrl,
  failureMessage: setup.failureMessage,
  report: setup.report === null ? null : renderSetupReport(setup.report),
  deniedHosts: setup.report?.deniedHosts ?? [],
  derivedHosts: setup.report?.derivedHosts ?? [],
  createdAt: setup.createdAt.toISOString(),
  endedAt: setup.endedAt?.toISOString() ?? null,
  skippedFromSetupId: setup.skippedFromSetupId,
});

/**
 * docs/specs/repository-setup-and-services.md. The product page lists the repositories the GitHub
 * App can read, with their setup state, and starts setup runs. Nothing starts a setup by itself.
 */
export const registerRepositorySetupRoutes = (app: FastifyInstance, dependencies: RepositorySetupRouteDependencies): void => {
  useSchemasAsDocumentation(app);

  const deciderOf = async (request: FastifyRequest): Promise<string | null> => {
    // The admin guard sets the principal on every admin route. A server without the guard names no one.
    const principal = request.principal;
    if (principal === undefined) return null;
    if (principal.apiKeyId !== null) return `API key ${principal.apiKeyId}`;
    return dependencies.userName(principal.userId);
  };

  /** The App-visible repositories this product can set up: its own, and those no product owns. */
  const candidatesOf = async (tenantId: string, productId: string) => {
    const registered = new Map((await dependencies.registeredRepositories(tenantId)).filter((repository) => repository.absentSince === null).map((repository) => [repository.fullName, repository]));
    const seen = new Map<string, string>();
    for (const installationId of await dependencies.installations(tenantId)) {
      for (const repository of await dependencies.listInstallationRepositories(installationId)) {
        if (!seen.has(repository.fullName)) seen.set(repository.fullName, installationId);
      }
    }
    return [...seen.entries()]
      // docs/specs/repository-membership.md. A claim no admin accepted makes no owner, so another
      // product can still set the repository up.
      .filter(([fullName]) => {
        const owner = registered.get(fullName);
        return owner === undefined || owner.productId === productId || !isMember(owner);
      })
      .map(([fullName, githubInstallationId]) => {
        const owner = registered.get(fullName);
        return { fullName, githubInstallationId, registered: owner !== undefined && owner.productId === productId ? owner : null };
      })
      .sort((left, right) => (left.fullName < right.fullName ? -1 : 1));
  };

  app.get<{ Params: { id: string } }>(
    "/admin/products/:id/repository-setups",
    {
      schema: {
        tags: ["products"],
        operationId: "listRepositorySetups",
        summary: "List repositories and their setups",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(workspaceQuery),
        response: { 200: schemaOf(z.array(repositorySetupSchema)), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const latest = new Map((await dependencies.setups.latestByProduct(product.id)).map((setup) => [setup.repositoryFullName, setup]));
      const failures = (await dependencies.buildAheadFailures?.(tenant.id)) ?? new Map<string, BuildAheadFailureView[]>();
      return (await candidatesOf(tenant.id, product.id)).map((candidate) => {
        const setup = latest.get(candidate.fullName);
        return {
          fullName: candidate.fullName,
          githubInstallationId: candidate.githubInstallationId,
          registered: candidate.registered !== null,
          needsSetupReason: candidate.registered?.needsSetupReason ?? null,
          membership: candidate.registered === null ? null : membershipOf(candidate.registered),
          buildAheadFailures: failures.get(candidate.fullName) ?? [],
          setup: setup === undefined ? null : toSetup(setup),
        };
      });
    },
  );

  app.post<{ Params: { id: string; repositoryId: string } }>(
    "/admin/products/:id/repositories/:repositoryId/membership",
    {
      schema: {
        tags: ["products"],
        operationId: "decideRepositoryMembership",
        summary: "Accept or reject a repository",
        description: "Decides the claim of the repository on this product. Runs change only an accepted repository.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string(), repositoryId: z.string() })),
        body: schemaOf(decisionSchema),
        response: { 200: schemaOf(repositorySetupSchema.shape.membership.unwrap()), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const body = decisionSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const decided = await dependencies.repositories.decideMembership({
        tenantId: tenant.id,
        productId: product.id,
        repositoryId: request.params.repositoryId,
        membership: body.data.decision === "accept" ? "accepted" : "rejected",
        decidedBy: await deciderOf(request),
        at: new Date(),
      });
      if (decided === null) return reply.code(404).send({ error: "the repository claims no membership in this product" });
      if (decided.membership === "accepted") await dependencies.buildAhead?.afterAccept(tenant.id, decided.fullName);
      return membershipOf(decided);
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/repository-setups/:id/events",
    {
      schema: {
        tags: ["products"],
        operationId: "listRepositorySetupEvents",
        summary: "List the events of a setup",
        description: "Lists the faults and the decisions of the setup run, in order.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(eventsQuerySchema),
        response: { 200: schemaOf(runEventPageSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = eventsQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const setup = await dependencies.setups.findById(request.params.id);
      // The tenant check is part of the lookup. SDD section 52 forbids relying on the caller.
      if (setup === null || setup.tenantId !== tenant.id) return reply.code(404).send({ error: "setup not found" });
      const page = await dependencies.events.list({
        tenantId: tenant.id,
        subject: { setupId: setup.id },
        limit: query.data.limit,
        ...(query.data.cursor === undefined ? {} : { cursor: query.data.cursor }),
      });
      return { items: page.items.map(toEventJson), nextCursor: page.nextCursor };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/admin/products/:id/repository-setups/history",
    {
      schema: {
        tags: ["products"],
        operationId: "listRepositorySetupHistory",
        summary: "List the setup history",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(historyQuery),
        response: { 200: schemaOf(z.array(setupHistoryEntrySchema)), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = historyQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const setups = await dependencies.setups.listForRepository(product.id, query.data.repository);
      const issues = (await dependencies.appChangeIssues?.listForRepository(tenant.id, query.data.repository)) ?? [];
      const diagnoses = await Promise.all(setups.map((setup) => setupDiagnosisOf(dependencies.events, tenant.id, setup)));
      return setups.map((setup, index) => {
        const usage = setup.sessionUsage;
        return {
          ...toSetup(setup),
          diagnosis: toDiagnosisJson(diagnoses[index] ?? null),
          workflowId: setup.workflowId,
          temporalRunId: setup.temporalRunId,
          warm: setup.warm,
          proofMs: setup.proofMs,
          warmProofMs: setup.warmProofMs,
          session:
            usage === null
              ? null
              : {
                  runner: usage.runner,
                  model: usage.model,
                  outcome: usage.outcome,
                  durationMs: usage.durationMs,
                  tokens: usage.tokens,
                  costUsd: usage.costUsd,
                  turns: usage.turns ?? null,
                  modelMs: usage.modelMs ?? null,
                  toolMs: usage.toolMs ?? null,
                },
          appChangeIssues: issues
            .filter((issue) => issue.setupId === setup.id)
            .map((issue) => ({ identifier: issue.linearIssueIdentifier, url: issue.linearIssueUrl, changes: issue.changes, outcome: issue.outcome })),
        };
      });
    },
  );

  /**
   * docs/specs/private-stack-onboarding.md. Before a setup starts: the derived hosts of the
   * repository that no allow list or host credential covers, so the operator adds them first.
   */
  app.get<{ Params: { id: string } }>(
    "/admin/products/:id/repository-setups/derived-hosts",
    {
      schema: {
        tags: ["products"],
        operationId: "listSetupDerivedHosts",
        summary: "List the hosts a setup needs",
        description: "Reads the repository and lists each host that no allow list and no host credential covers.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        querystring: schemaOf(historyQuery),
        response: { 200: schemaOf(z.object({ hosts: z.array(derivedHostSchema) })), 400: errorSchema, 404: errorSchema, 422: errorSchema },
      },
    },
    async (request, reply) => {
      const query = historyQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(query.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const candidate = (await candidatesOf(tenant.id, product.id)).find((entry) => entry.fullName === query.data.repository);
      if (candidate === undefined) return reply.code(422).send({ error: `The product cannot set up ${query.data.repository}.` });
      if (dependencies.derivedHosts === undefined) return { hosts: [] };
      const coverage = (await dependencies.derivedHostCoverage?.(tenant.id, product.id)) ?? {
        allowedDomains: product.allowedDomains,
        credentialHosts: [],
        githubRepositories: [],
      };
      // DI-21.402. The read stores the mapping coverage on each entry. A list that the save checks
      // refuse applies in no sandbox (DI-21.392), so it covers nothing here either.
      const stored = coverage.registryMappings ?? [];
      const mappings = validateRegistryMappings(stored).length === 0 ? stored : [];
      const derived = await dependencies.derivedHosts(candidate.fullName, candidate.githubInstallationId, mappings);
      return { hosts: uncoveredDerivedHosts(derived, coverage) };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/admin/products/:id/repository-setups",
    {
      schema: {
        tags: ["products"],
        operationId: "startRepositorySetups",
        summary: "Start setup runs",
        description: "Starts one setup run for each repository. It also accepts the claim of the repository on the product.",
        security: SESSION_SECURITY,
        params: schemaOf(z.object({ id: z.string() })),
        body: schemaOf(startSchema),
        response: { 202: schemaOf(z.array(z.object({ fullName: z.string(), setupId: z.string() }))), 400: errorSchema, 404: errorSchema, 422: errorSchema },
      },
    },
    async (request, reply) => {
      const body = startSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const tenant = await dependencies.tenants.findByWorkspace(body.data.linearWorkspaceId);
      if (!tenant) return reply.code(404).send({ error: "tenant not found" });
      const product = await dependencies.products.findById(tenant.id, request.params.id);
      if (!product) return reply.code(404).send({ error: "product not found" });
      const candidates = new Map((await candidatesOf(tenant.id, product.id)).map((candidate) => [candidate.fullName, candidate]));
      const unknown = body.data.repositories.filter((fullName) => !candidates.has(fullName));
      if (unknown.length > 0) {
        return reply.code(422).send({ error: `The product cannot set up these repositories: ${unknown.join(", ")}.` });
      }
      const latest = new Map((await dependencies.setups.latestByProduct(product.id)).map((setup) => [setup.repositoryFullName, setup]));
      // docs/specs/repository-membership.md. An admin who starts a setup of a repository chose it for
      // this product, so the start accepts its claim.
      const decidedBy = await deciderOf(request);
      for (const fullName of new Set(body.data.repositories)) {
        const registered = candidates.get(fullName)?.registered ?? null;
        if (registered === null || registered.membership === "accepted") continue;
        await dependencies.repositories.decideMembership({
          tenantId: tenant.id,
          productId: product.id,
          repositoryId: registered.id,
          membership: "accepted",
          decidedBy,
          at: new Date(),
        });
        await dependencies.buildAhead?.afterAccept(tenant.id, fullName);
      }
      const started: Array<{ fullName: string; setupId: string }> = [];
      for (const fullName of [...new Set(body.data.repositories)]) {
        const running = latest.get(fullName);
        // One setup per repository at a time: a second start shows the running one.
        if (running !== undefined && ACTIVE.includes(running.status)) {
          started.push({ fullName, setupId: running.id });
          continue;
        }
        const workflowId = setupWorkflowId(tenant.id, fullName);
        const setup = await dependencies.setups.create({
          tenantId: tenant.id,
          productId: product.id,
          repositoryFullName: fullName,
          githubInstallationId: candidates.get(fullName)!.githubInstallationId,
          workflowId,
          ...(body.data.openSpec === true ? { openSpec: true } : {}),
        });
        if (!(await dependencies.startSetup({ setupId: setup.id, workflowId }))) {
          await dependencies.setups.update(setup.id, {
            status: "failed",
            failureMessage: "Another setup of this repository runs, from another product.",
            endedAt: new Date(),
          });
        }
        started.push({ fullName, setupId: setup.id });
      }
      return reply.code(202).send(started);
    },
  );
};
