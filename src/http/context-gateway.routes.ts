import type { FastifyInstance } from "fastify";
import { CONTEXT_GATEWAY_PATH, ContextGatewayUnauthorizedError, type ContextGateway } from "~/domain/context/context-gateway.js";

/**
 * docs/specs/refiner-context-search.md. The context gateway over the MCP Streamable HTTP transport,
 * as the retro gateway: a POST carries one JSON-RPC message, or a batch, and gets JSON back. A GET
 * answers 405. The bearer token is the only credential, and it reaches no log line. The route is
 * outside the admin guard and outside the OpenAPI document.
 */
export const registerContextGatewayRoutes = (app: FastifyInstance, gateway: Pick<ContextGateway, "authorize" | "handle">): void => {
  app.post(CONTEXT_GATEWAY_PATH, { schema: { hide: true } }, async (request, reply) => {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (token === "") return reply.code(401).send({ error: "the context gateway needs a bearer token" });
    let session;
    try {
      session = await gateway.authorize(token);
    } catch (error) {
      if (error instanceof ContextGatewayUnauthorizedError) return reply.code(401).send({ error: error.message });
      throw error;
    }
    const body = request.body;
    const messages = Array.isArray(body) ? (body as unknown[]) : [body];
    if (messages.length === 0 || messages.length > 20) return reply.code(400).send({ error: "send one JSON-RPC message, or a batch of at most 20" });
    const answers = [];
    for (const message of messages) {
      const answer = await gateway.handle(session, message !== null && typeof message === "object" ? message : {});
      if (answer !== null) answers.push(answer);
    }
    if (answers.length === 0) return reply.code(202).send();
    return reply.header("content-type", "application/json").send(Array.isArray(body) ? answers : answers[0]);
  });

  app.get(CONTEXT_GATEWAY_PATH, { schema: { hide: true } }, (_request, reply) => reply.code(405).header("allow", "POST").send());
  app.delete(CONTEXT_GATEWAY_PATH, { schema: { hide: true } }, (_request, reply) => reply.code(405).header("allow", "POST").send());
};
