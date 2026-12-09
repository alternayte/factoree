# Sandbox URL

Amends `docs/specs/refiner-context-search.md` and `docs/specs/retro-web-research.md`. GitHub issue 208.

## What it does
An install whose public URL is private can set `FACTOREE_SANDBOX_URL`, the base URL at which a sandbox reaches the API. The context gateway and the retro gateway use it, and every link for a human keeps the public URL. Before a refiner or a retro session, the worker checks from the sandbox that the gateway answers. When it does not, the session runs without the gateway, Factoree records the fault, and a run freezes its context suggestions as in 0.37.0.

## Decisions
- `FACTOREE_SANDBOX_URL` is an optional env var, with the same format as `FACTOREE_PUBLIC_URL` — the public URL is an env var, and both are facts of the ingress that the operator sets at deploy time.
- It defaults to `FACTOREE_PUBLIC_URL` — an install that works today needs no change.
- The context gateway URL and the retro gateway URL are the sandbox URL plus the gateway path. The sandbox egress allows the host of the sandbox URL instead of the host of the public URL — the gateways are the only thing a sandbox reaches on the API.
- The run page, product page, evidence, open link, Linear, pull request, webhook and callback URLs keep `FACTOREE_PUBLIC_URL` — a human and a webhook sender reach the API there.
- The Helm chart gets a `sandboxURL` value next to `publicURL`. Helm and compose write it to the worker and the API as `FACTOREE_SANDBOX_URL` — the API shows it.
- Install settings show "Sandboxes reach the API at <url>" as a read-only line — an operator sees a private host there before a run degrades.
- `docs/quickstart.md` states that an install with a private public URL sets the sandbox URL to a public host that serves only `/context-gateway/mcp` and `/retro-gateway/mcp`. The per-session bearer token is the only credential on those paths.
- Before the refiner session, the worker runs one `curl` from the work sprite to the gateway URL, with the egress in force and a short timeout. Any HTTP answer counts as reachable — the check proves the network path, and the gateway refuses the request without a token. The check adds under a second, and curl is in the sandbox image.
- When the refiner check fails, Factoree records a `context_gateway_unreachable` run event with the gateway URL and the curl error. The refiner session gets no gateway and no "Context search" prompt section — a dead MCP server only wastes agent turns.
- After a failed refiner check, the context resolution freezes the suggestions as in 0.37.0: each keyword hit freezes with its source's authority and classification, within the context budget — DI-5.13: a context source never makes a run worse, and a deploy mistake must not drop the company standards from every run.
- The run page "Context search" section shows "Gateway unreachable" with the URL when the event exists — an empty list is not a diagnosis.
- Before a retro session that uses the gateway, the worker runs the same check from the retro sandbox. When it fails, the session runs without the gateway, and the retro records a `gateway_unreachable` entry in its events with the URL and the error. The retro page shows it — the retro already records its faults there.
- A follow-up run checks again — the operator may fix the URL between runs.

## Out
- An install setting in the UI for the sandbox URL.
- A separate API port or listener for the gateways. The operator routes the two paths at the ingress.
- A gateway check for the implementer, the validator or the reviewer. They get no gateway.
- A check of the sandbox URL at boot. Only a sandbox can test the path a sandbox takes.

## How I know it works
- An install with `FACTOREE_SANDBOX_URL` unset: the install settings show the public URL as the sandbox URL, and a refiner session's gateway log shows its searches as before.
- An install with `FACTOREE_SANDBOX_URL` set to a public host that routes only the two gateway paths, and a private public URL: a refiner session's gateway log shows a search and a read, and the run's Linear post links the run page on the private host.
- `FACTOREE_SANDBOX_URL` set to a host the sandbox cannot resolve: the run shows a `context_gateway_unreachable` event, the "Context search" section shows "Gateway unreachable", the context contract holds the keyword suggestions, and the run continues.
- The same URL on a retro with web search: the retro page lists the `gateway_unreachable` fault, and the retro ends with findings from the run data.
