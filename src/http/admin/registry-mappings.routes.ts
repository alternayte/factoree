import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  MAX_REGISTRY_MAPPINGS,
  REGISTRY_MAPPING_KINDS,
  registryMappingOf,
  validateRegistryMappings,
  type RegistryMappingStore,
} from "~/domain/products/registry-mappings.js";
import type { ProductRegistry } from "~/domain/products/product-registry.js";
import type { TenantRegistry } from "~/domain/products/tenant-registry.js";
import { errorSchema, schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";
import { workspaceQuerySchema } from "./schemas.js";

const TAGS = ["products"];
const idParams = schemaOf(z.object({ id: z.string() }));
const workspaceQuery = schemaOf(workspaceQuerySchema);

const mappingSchema = z
  .object({
    kind: z.enum(REGISTRY_MAPPING_KINDS),
    /** `url`: the private URL prefix. `go`: the Go module path prefix. */
    source: z.string(),
    /** `url`: the reachable URL prefix. `go`: the GOPROXY URL. */
    target: z.string(),
  })
  .strict();

const bodySchema = z.object({ mappings: z.array(mappingSchema).max(MAX_REGISTRY_MAPPINGS * 2) }).strict();
const listSchema = z.object({ mappings: z.array(mappingSchema) });

export interface RegistryMappingRouteDependencies {
  products: ProductRegistry;
  tenants: TenantRegistry;
  mappings: RegistryMappingStore;
}

/**
 * docs/specs/registry-mapping.md. The registry mappings of one product. A save checks the whole
 * list before it writes, so a failed check answers 422 and the product keeps its old list
 * (DI-17.06). A change needs no build-ahead: each sandbox applies the mappings after its checkout.
 */
export const registerRegistryMappingRoutes = (app: FastifyInstance, dependencies: RegistryMappingRouteDependencies): void => {
  useSchemasAsDocumentation(app);

  const productOf = async (linearWorkspaceId: string, productId: string): Promise<{ tenantId: string; productId: string } | null> => {
    const tenant = await dependencies.tenants.findByWorkspace(linearWorkspaceId);
    if (!tenant) return null;
    const product = await dependencies.products.findById(tenant.id, productId);
    return product ? { tenantId: tenant.id, productId: product.id } : null;
  };

  app.get<{ Params: { id: string } }>(
    "/admin/products/:id/registry-mappings",
    {
      schema: {
        tags: TAGS,
        operationId: "listRegistryMappings",
        summary: "List the registry mappings",
        security: SESSION_SECURITY,
        params: idParams,
        querystring: workspaceQuery,
        response: { 200: schemaOf(listSchema), 400: errorSchema, 404: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuerySchema.safeParse(request.query);
      if (!query.success) return reply.code(400).send({ error: "invalid request" });
      const found = await productOf(query.data.linearWorkspaceId, request.params.id);
      if (found === null) return reply.code(404).send({ error: "product not found" });
      return { mappings: await dependencies.mappings.list(found.tenantId, found.productId) };
    },
  );

  app.put<{ Params: { id: string } }>(
    "/admin/products/:id/registry-mappings",
    {
      schema: {
        tags: TAGS,
        operationId: "putRegistryMappings",
        summary: "Replace the registry mappings",
        description: "Replaces the whole list, or refuses it as a whole.",
        security: SESSION_SECURITY,
        params: idParams,
        querystring: workspaceQuery,
        body: schemaOf(bodySchema),
        response: { 200: schemaOf(listSchema), 400: errorSchema, 404: errorSchema, 422: errorSchema },
      },
    },
    async (request, reply) => {
      const query = workspaceQuerySchema.safeParse(request.query);
      const body = bodySchema.safeParse(request.body);
      if (!query.success || !body.success) return reply.code(400).send({ error: "invalid request" });
      const found = await productOf(query.data.linearWorkspaceId, request.params.id);
      if (found === null) return reply.code(404).send({ error: "product not found" });
      const problems = validateRegistryMappings(body.data.mappings);
      if (problems.length > 0) return reply.code(422).send({ error: problems.join(" ") });
      await dependencies.mappings.replace(found.tenantId, found.productId, body.data.mappings.map(registryMappingOf));
      return { mappings: await dependencies.mappings.list(found.tenantId, found.productId) };
    },
  );
};
