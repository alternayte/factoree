import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  brandServiceBindingName,
  type SurrogateCredentialBroker,
} from "~/domain/security/surrogate-broker.js";

const extractPresentedSurrogateToken = (request: FastifyRequest): string => {
  const bearerHeader = request.headers.authorization;
  if (typeof bearerHeader === "string" && bearerHeader.startsWith("Bearer ")) {
    return bearerHeader.slice("Bearer ".length).trim();
  }
  const xApiKey = request.headers["x-api-key"];
  if (typeof xApiKey === "string") return xApiKey.trim();
  const apiKey = request.headers["api-key"];
  if (typeof apiKey === "string") return apiKey.trim();
  return "";
};

const flattenIncomingHeaders = (request: FastifyRequest): Record<string, string | undefined> => {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(request.headers)) {
    if (typeof value === "string") result[key] = value;
    else if (Array.isArray(value)) result[key] = value.join(", ");
  }
  return result;
};

/**
 * Exposes `/surrogate/:binding/*` as an out-of-sandbox HTTP proxy. It accepts only active
 * `fct_surr_*` tokens, enforces method/path/budget rules on the host side, and overwrites
 * upstream credential headers on the wire. Upstream redirects are not followed (`redirect: "manual"`),
 * preventing a redirect from carrying an injected header to another origin.
 */
export const registerSurrogateGatewayRoutes = (
  app: FastifyInstance,
  broker: SurrogateCredentialBroker,
): void => {
  app.all<{ Params: { binding: string; "*": string } }>(
    "/surrogate/:binding/*",
    { schema: { hide: true } },
    async (request, reply) => {
      let bindingName;
      try {
        bindingName = brandServiceBindingName(request.params.binding);
      } catch {
        return reply.code(400).send({ error: "invalid_binding_name" });
      }

      const prefix = `/surrogate/${request.params.binding}`;
      const rawPathWithQuery = request.raw.url?.startsWith(prefix)
        ? request.raw.url.slice(prefix.length) || "/"
        : `/${request.params["*"]}`;

      const decision = broker.authorizeAndInject({
        bindingName,
        presentedToken: extractPresentedSurrogateToken(request),
        method: request.method,
        rawPathWithQuery,
        incomingHeaders: flattenIncomingHeaders(request),
      });

      if (!decision.allowed) {
        return reply.code(decision.httpStatus).send({ error: decision.reasonCode });
      }

      const methodAllowsBody = request.method !== "GET" && request.method !== "HEAD";
      const serializedBody =
        !methodAllowsBody || request.body === undefined || request.body === null
          ? undefined
          : typeof request.body === "string" || Buffer.isBuffer(request.body)
            ? request.body
            : JSON.stringify(request.body);

      const downstream = new AbortController();
      const cancelIfDisconnected = () => {
        if (!reply.raw.writableFinished) downstream.abort();
      };
      reply.raw.once("close", cancelIfDisconnected);
      if (reply.raw.destroyed) downstream.abort();
      try {
        const upstream = await fetch(decision.upstreamUrl, {
          method: request.method,
          headers: decision.sanitizedHeaders,
          ...(serializedBody === undefined ? {} : { body: serializedBody }),
          redirect: "manual",
          signal: downstream.signal,
        });
        const contentType = upstream.headers.get("content-type");
        if (contentType !== null) reply.header("content-type", contentType);
        return reply.code(upstream.status).send(upstream.body ?? undefined);
      } catch (error) {
        if (!downstream.signal.aborted) throw error;
      }
    },
  );
};
