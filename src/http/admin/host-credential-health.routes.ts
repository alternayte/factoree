import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { HostCredentialHealthStore } from "~/domain/products/host-credential-health.js";
import { HOST_CREDENTIAL_KINDS, type HostCredentialKind } from "~/domain/products/host-credentials.js";
import { principalOf } from "../auth/admin-guard.js";
import { schemaOf, SESSION_SECURITY, useSchemasAsDocumentation } from "../openapi.js";

const healthSchema = z.object({
  /** The time of the newest test of a credential the caller sees, or null before the first one. */
  lastTestAt: z.string().nullable(),
  refused: z.array(
    z.object({
      linearWorkspaceId: z.string(),
      productId: z.string(),
      productName: z.string(),
      kind: z.enum(HOST_CREDENTIAL_KINDS),
      host: z.string(),
      /** What the host answered to the last test. */
      answer: z.string(),
      testedAt: z.string(),
      refusedAt: z.string(),
    }),
  ),
});

/**
 * docs/specs/host-credential-health.md. The refused host credentials of Install settings. An admin of
 * the setup workspace sees the whole install, and any other member the products of their workspaces.
 */
export const registerHostCredentialHealthRoutes = (app: FastifyInstance, dependencies: { store: Pick<HostCredentialHealthStore, "health"> }): void => {
  useSchemasAsDocumentation(app);
  app.get(
    "/admin/install/host-credential-health",
    {
      schema: {
        tags: ["install"],
        operationId: "getHostCredentialHealth",
        summary: "List the refused host credentials",
        description: "An install admin sees the whole install. Other people see the products of their workspaces.",
        security: SESSION_SECURITY,
        response: { 200: schemaOf(healthSchema) },
      },
    },
    async (request): Promise<z.infer<typeof healthSchema>> => {
      const principal = principalOf(request);
      const { lastTestAt, refused } = await dependencies.store.health(principal.operatorAdmin ? null : principal.memberships.map((membership) => membership.tenantId));
      return {
        lastTestAt: lastTestAt?.toISOString() ?? null,
        refused: refused.map((entry) => ({
          linearWorkspaceId: entry.linearWorkspaceId,
          productId: entry.productId,
          productName: entry.productName,
          kind: entry.kind as HostCredentialKind,
          host: entry.host,
          answer: entry.state.answer,
          testedAt: entry.state.testedAt.toISOString(),
          refusedAt: (entry.state.refusedAt ?? entry.state.testedAt).toISOString(),
        })),
      };
    },
  );
};
