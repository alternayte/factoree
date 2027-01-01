import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PR_PROOF_MODES } from "~/domain/pr-proof/pr-proof.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import type { PrismaPrProofStore, PrProofView } from "~/persistence/prisma/pr-proof.prisma.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

/** docs/specs/pr-proof.md. The two settings of a repository. */
export const prProofSettingsSchema = z.object({
  mode: z.enum(PR_PROOF_MODES).default("off"),
  failsCheck: z.boolean().default(false),
});
export type PrProofSettings = z.infer<typeof prProofSettingsSchema>;

const proofSchema = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  headSha: z.string(),
  trigger: z.enum(["automatic", "asked"]),
  askedBy: z.string().nullable(),
  status: z.enum(["waiting", "running", "finished", "cancelled"]),
  conclusion: z.enum(["success", "neutral", "failure"]).nullable(),
  result: z.string().nullable(),
  issue: z.object({ reference: z.string(), url: z.string() }).nullable(),
  /** Null when a session recorded no cost. */
  costUsd: z.number().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
});

const pageSchema = z.object({
  repository: z.object({ id: z.string(), fullName: z.string(), mode: z.enum(PR_PROOF_MODES), failsCheck: z.boolean(), ready: z.boolean() }),
  proofs: z.array(proofSchema),
  nextCursor: z.string().nullable(),
});

const params = z.object({ id: z.string(), repositoryId: z.string() });
const listQuery = z.object({ linearWorkspaceId: z.string().min(1), cursor: z.string().min(1).optional() });
const updateSchema = prProofSettingsSchema.extend({ linearWorkspaceId: z.string().min(1) });

const toProof = (proof: PrProofView): z.infer<typeof proofSchema> => ({ ...proof, createdAt: proof.createdAt.toISOString(), endedAt: proof.endedAt?.toISOString() ?? null });

/** docs/specs/pr-proof.md. The settings and the proofs of one repository. */
export const registerPrProofRoutes = (app: FastifyInstance, dependencies: { tenants: TenantRegistry; products: Pick<ProductRegistry, "findById">; proofs: PrismaPrProofStore }): void => {
  useSchemasAsDocumentation(app);
  const { tenants, products, proofs } = dependencies;

  /** The repository, when the product and the workspace hold it. */
  const repositoryOf = async (linearWorkspaceId: string, productId: string, repositoryId: string) => {
    const tenant = await tenants.findByWorkspace(linearWorkspaceId);
    if (!tenant || !(await products.findById(tenant.id, productId))) return null;
    const repository = await proofs.repository(repositoryId);
    return repository === null || repository.tenantId !== tenant.id || repository.productId !== productId ? null : repository;
  };

  app.get<{ Params: z.infer<typeof params> }>(
    "/admin/products/:id/repositories/:repositoryId/pr-proofs",
    {
      schema: {
        tags: ["products"],
        operationId: "listPrProofs",
        summary: "List the PR proofs",
        description: "Lists the proofs of the pull requests that Factoree did not open, newest first, with the two settings of the repository.",
        security: SESSION_SECURITY,
        params: schemaOf(params),
        querystring: schemaOf(listQuery),
        response: { 200: schemaOf(pageSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = listQuery.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: query.error.flatten() });
      const repository = await repositoryOf(query.data.linearWorkspaceId, request.params.id, request.params.repositoryId);
      if (repository === null) return reply.code(404).send({ error: "repository not found" });
      const page = await proofs.list({ tenantId: repository.tenantId, productId: repository.productId, repositoryId: repository.id, cursor: query.data.cursor ?? null });
      const { id, fullName, mode, failsCheck, ready } = repository;
      return { repository: { id, fullName, mode, failsCheck, ready }, proofs: page.proofs.map(toProof), nextCursor: page.nextCursor };
    },
  );

  app.put<{ Params: z.infer<typeof params> }>(
    "/admin/products/:id/repositories/:repositoryId/pr-proof-settings",
    {
      schema: {
        tags: ["products"],
        operationId: "updatePrProofSettings",
        summary: "Change the PR proof settings",
        description: "Sets when Factoree proves the pull requests that it did not open, and whether a failed requirement fails the check.",
        security: SESSION_SECURITY,
        params: schemaOf(params),
        body: schemaOf(updateSchema),
        response: { 200: schemaOf(prProofSettingsSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const body = updateSchema.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
      const { linearWorkspaceId, mode, failsCheck } = body.data;
      const repository = await repositoryOf(linearWorkspaceId, request.params.id, request.params.repositoryId);
      if (repository === null) return reply.code(404).send({ error: "repository not found" });
      await proofs.updateSettings({ tenantId: repository.tenantId, productId: repository.productId, repositoryId: repository.id, mode, failsCheck });
      return { mode, failsCheck };
    },
  );
};
