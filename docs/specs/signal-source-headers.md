# Signal source headers

Amends `docs/specs/retro-agent.md` (the bearer token and the `{since}` text of a signal source) and `docs/specs/retro-web-research.md` (the credential of a live call). Closes issues 217 and 218.

## What it does
A signal source sends the request headers that its MCP server needs, so a key of New Relic, Sentry or Datadog works without OAuth. A query can name the start and the end of the retro window in ISO 8601 or as an epoch number. The connection test shows the arguments that each query sent.

## Decisions

### Headers
- A signal source holds up to 10 headers, each a name and a value, in place of one bearer secret. — Datadog needs two keys, and New Relic and Sentry use their own schemes.
- A value names a product secret as `{secret:NAME}`. Factoree stores the template and never the secret. — The page and the API can then show the header.
- A header whose name holds `auth`, `key`, `token`, `secret`, `password` or `cookie` must name a product secret. — A pasted key would be readable on the page.
- Factoree refuses the headers that its client sets, such as `Host`, `Content-Type`, `Accept` and `Mcp-Session-Id`. — A second value breaks the protocol.
- The worker and the API put the secret in. The retro queries, the live calls and the connection test use the same headers. — One source has one way to sign in, and no secret enters the sandbox.
- A source with a header other than `Authorization` follows no redirect, and the error says so. — `fetch` sends such a header on to another host.
- A source from an earlier release keeps its bearer secret as `Authorization: Bearer {secret:NAME}`. A save writes the bearer secret to the old column too. — The pods of the previous release still read it during an upgrade.

### Time
- `{since}` and `{until}` are ISO 8601. `{since_epoch_s}`, `{since_epoch_ms}`, `{until_epoch_s}` and `{until_epoch_ms}` are epoch numbers. — A fixed list covers the common query languages and is easy to check.
- `until` is the start of this retro, and `since` is the `until` of the last successful one. — Two retros then read windows that meet.
- An argument that holds only an epoch placeholder becomes a number. Inside a longer text it becomes digits. — A tool with a number argument refuses a text.

### Servers with no HTTP
- The operator runs a server that speaks only stdio behind an HTTP bridge on their own network. — Factoree starts no foreign process on the worker.

## Out
- OAuth sign-in to a signal source.
- Headers on a context source.
- A free date format.

## How I know it works
- A New Relic source with `Api-Key: {secret:...}` passes the connection test and lists its tools.
- A Sentry source with `Authorization: Sentry-Bearer {secret:...}` passes the connection test.
- A Datadog source with two key headers passes the connection test.
- A bearer source from 0.45.0 works after the upgrade with no edit, and its form shows the `Authorization` header.
- A query with `{since_epoch_ms}` and `{until_epoch_ms}` shows both as numbers in the connection test.
- The secret value appears in no retro event, no worker log line, no API answer and no file of the sandbox.
