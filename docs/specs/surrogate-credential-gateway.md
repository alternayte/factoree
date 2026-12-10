# Surrogate credential gateway

Amends `docs/factoree-sdd.md` §30. Relates to GitHub issue 25.

## Why

Today a model provider credential reaches the agent session as an environment variable
(`src/domain/products/runner-credentials.ts` attaches it to the sandbox, and every non-isolated
command inherits it). SDD §30 keeps GitHub, Linear, production and admin credentials out of the
session, but the model credential is exempt because a coding agent must spend one. So untrusted
repository code or a prompt injection that runs a shell command in the session can read the model
credential and send it anywhere an allowed egress host accepts it.

`host_credential` (`docs/specs/host-credentials.md`) already solves the same class of problem for
registry, package and git credentials: the secret stays outside the guest and the provider injects
it on the wire. This spec applies that shape to the model credential, and adds per-run scoping,
budgets, revocation and an audit trail, so the credential a session holds is a token that is useless
off the one route, after the Run, or past its budget.

## What it does

An operator binds a Project's model provider behind the gateway. Each Run mints a short-lived
surrogate token per role. The sandbox holds the surrogate token and a base URL that points at the
gateway, never the real credential. The agent CLI calls the gateway as if it were the provider; the
gateway checks the token, the method, the path and the budget, strips the guest's auth headers,
injects the real credential on the wire, and forwards. When the Run ends its tokens are revoked.

## Decisions

- The broker holds every real credential and authorizes each outbound request
  (`src/domain/security/surrogate-broker.ts`). A guest never holds a value that works off the gateway.
- A surrogate token is `fct_surr_` and 24 random bytes. The broker stores only its SHA-256 and
  compares in constant time — a leaked audit log or lease table reveals no usable token.
- A lease binds a token to one Run, one role, one binding, a TTL, a request count and a cost cap. The
  gateway refuses a token that is expired, revoked, over budget, on the wrong binding, wrong method or
  wrong path, before it forwards anything.
- The gateway strips `authorization`, `x-api-key`, `api-key`, `x-goog-api-key`, `proxy-authorization`,
  `host`, `connection` and `content-length` from the guest and sets the real credential itself — a
  guest can neither read the upstream secret nor substitute another account's credential over an
  allowed route.
- Upstream redirects are not followed (`redirect: "manual"`) — a redirect must not carry the injected
  header to another origin.
- The projection is additive (`src/domain/security/brokered-runner-environment.ts`). It takes the
  plaintext runner environment, replaces each known model credential with the Run's surrogate token,
  and points the provider base URL at the gateway. A Project that does not enable the gateway keeps
  today's behaviour, so nothing changes until an operator turns it on.
- Claude Code reads `ANTHROPIC_AUTH_TOKEN` as a bearer token and `ANTHROPIC_API_KEY` as an
  `x-api-key` header, and the host from `ANTHROPIC_BASE_URL`. The projection covers all three and
  prefers the bearer token when a Project holds both.
- The gateway route is mounted outside the admin guard and outside the OpenAPI document, like the
  retro gateway (`src/http/surrogate-gateway.routes.ts`).
- The companion guard `src/domain/security/service-credential-formats.ts` refuses runner environment
  values that carry a service-credential format (database URIs with a password, Azure storage and
  Service Bus keys, SAS signatures, PEM private keys, AWS access key ids, Langfuse secret keys) that
  the model-provider name and value tests miss. Local emulator and loopback values pass.

## Remaining (this PR is a draft)

- Mount `registerSurrogateGatewayRoutes` in `src/http/server.ts` behind an operator setting, and give
  the broker a durable, replica-shared lease store — the in-memory broker fits one process only.
- Call `buildBrokeredRunnerEnvironment` at the credential seam in the sandbox activities when the
  Project enables the gateway, mint at Run start and revoke at Run finalize.
- Make the egress policy default-deny to the gateway origin when the gateway is on — the broker scopes
  which credential leaves and where, not what an allowed request body carries, so it must pair with a
  minimal allow list.
- A Project-level toggle and the per-role spend caps in the product form.

## Out

- Inspecting the request body. The gateway controls the credential and the route, not the content of
  an allowed request — that is the egress allow list's job.
- A non-Anthropic provider binding. The projection is data-driven and extends to others, but this
  change ships the Anthropic binding only.
