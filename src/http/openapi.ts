import type { FastifyInstance } from "fastify";
import swagger from "@fastify/swagger";
import { z } from "zod";

declare module "fastify" {
  interface FastifySchema {
    /** Set on a route that checks `operatorAdmin` itself, so the document says who may call it. */
    access?: "install-admin";
  }
}

/**
 * A JSON Schema for the OpenAPI document. The route still validates with zod, so a schema here
 * is documentation only: DI-14.52.
 */
export const schemaOf = (schema: z.ZodType): Record<string, unknown> => {
  const document: Record<string, unknown> = { ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) };
  delete document.$schema;
  return document;
};

export const errorSchema = schemaOf(z.object({ error: z.unknown() }));

export const SESSION_SECURITY = [{ bearer: [] }, { session: [] }];
export const SETUP_SECURITY = [{ setupToken: [] }];

/**
 * docs/specs/release-0-1-0.md. `@fastify/swagger` writes the document of the administration,
 * settings and setup API from the route schemas. A route without a tag stays out of it, so the
 * webhooks and the probes are not part of the generated client.
 *
 * Fastify would validate a request against the schema with Ajv and serialise a response with
 * it. The zod validation of each route decides the status code, and a response schema must not
 * drop a field, so both compilers pass the data through unchanged. Each route module that
 * declares a schema sets them too, so it behaves the same in a test that mounts it alone.
 */
export const useSchemasAsDocumentation = (app: FastifyInstance): void => {
  app.setValidatorCompiler(() => (data: unknown) => ({ value: data }));
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
};

const TAGS: Record<string, string> = {
  setup: "The first setup of an install, with the setup token.",
  products: "Products, their settings, secrets, repositories and setup runs.",
  floor: "The factory floor, live and as a replay.",
  results: "The numbers of the Results page and the pull requests.",
  runs: "Runs, their evidence, events and transcripts.",
  "context sources": "The external context sources of a product.",
  install: "The settings and the health of the whole install.",
  session: "The person behind the call.",
  workspaces: "The Linear workspaces of the install.",
  "api-keys": "Your API keys.",
  retro: "Retros, their findings, signal sources and test reviews.",
  errors: "Error watch: error sources and production errors.",
  benchmark: "Benchmarks of the implementer.",
  qa: "QA sweeps and their findings.",
  "self-retro": "The self retro of the install.",
};

interface OperationSchema {
  tags?: readonly string[];
  operationId?: string;
  summary?: string;
  description?: string;
  security?: ReadonlyArray<Record<string, readonly string[]>>;
  access?: "install-admin";
  querystring?: unknown;
  body?: unknown;
}

const namesWorkspace = (part: unknown): boolean =>
  typeof part === "object" && part !== null && "properties" in part && "linearWorkspaceId" in (part.properties as object);

/** Who may call an operation, as `registerAdminGuard`, the setup token hook and the route decide it. */
const accessOf = (schema: OperationSchema, method: string): string => {
  if (schema.access === "install-admin") return "You must be an install admin: an admin of the Linear workspace that set up the install.";
  if (schema.security === undefined) return "It needs no authentication.";
  if (schema.security.some((entry) => "setupToken" in entry)) return "It needs the setup token, and answers 410 after setup is complete.";
  const workspace = namesWorkspace(schema.querystring) || namesWorkspace(schema.body);
  if (method === "GET") return workspace ? "You must be a member of the Linear workspace." : "You must be signed in.";
  return workspace ? "You must be an admin of the Linear workspace." : "You must be an admin of a Linear workspace.";
};

/** docs/specs/docs-site.md. The docs site shows each summary as the name of the operation. */
const assertDescribed = (schema: OperationSchema, route: string): void => {
  const words = schema.summary?.split(" ").length ?? 0;
  if (words < 2 || words > 7) throw new Error(`${route} needs a summary of 2 to 7 words in its route schema`);
  for (const tag of schema.tags ?? []) if (!(tag in TAGS)) throw new Error(`${route} has the tag "${tag}", which has no description in openapi.ts`);
};

export const registerOpenApi = (app: FastifyInstance, version: string): void => {
  useSchemasAsDocumentation(app);
  app.addHook("onRoute", ({ schema, method, url }) => {
    if (schema?.tags !== undefined) assertDescribed(schema, `${String(method)} ${url}`);
  });
  void app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Factoree",
        version,
        description:
          "The HTTP API of one Factoree install. The web UI uses the same API. Send an API key as `Authorization: Bearer <key>`. You create a key in the UI, and it has the access of the person who created it. Factoree records each call to `/admin` in its audit log.",
      },
      servers: [{ url: "https://{host}", description: "Your install.", variables: { host: { default: "factoree.example.com" } } }],
      tags: Object.entries(TAGS).map(([name, description]) => ({ name, description })),
      components: {
        securitySchemes: {
          bearer: { type: "http", scheme: "bearer", description: "A Factoree API key." },
          session: { type: "apiKey", in: "cookie", name: "better-auth.session_token", description: "The session of a person who signed in with Linear." },
          setupToken: { type: "http", scheme: "bearer", description: "The one-time setup token from the API log." },
        },
      },
    },
    hideUntagged: true,
    transform: ({ schema, url, route }) => {
      const { access, ...documented } = (schema ?? {}) as OperationSchema;
      const sentences = [documented.description, accessOf({ ...documented, ...(access === undefined ? {} : { access }) }, String(route.method))];
      return { schema: { ...documented, description: sentences.filter((text) => text !== undefined).join(" ") }, url };
    },
  });
};
