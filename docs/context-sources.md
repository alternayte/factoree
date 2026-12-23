# Context sources

This page tells you what each context source of a product gives the agents, when to add one, and what each authority class means.

## What a context source does

Before the refiner starts, the Linear source and the repository source give the items of the run: the issue, its comments, images and followed links, and the ADRs and docs of the repositories. Factoree freezes them in the context contract.

The sources you add work through the refiner. Factoree first runs a keyword pass over them, and the refiner prompt lists the hits as context suggestions. The refiner then searches every added source through the context gateway, a Factoree MCP server, and reads what applies. The issue does not have to name a guideline or a contract. The refiner lists each document the implementer needs, with a reason. Factoree freezes a listed document only when the gateway recorded the read, and writes it as a file in the work sprite. A suggestion the refiner does not list never reaches the implementer.

Only the refiner and the implementer read the context files. The user validator and the reviewer never get them, because they judge the result fresh. The run page lists each suggestion, search and read under **Context search**.

Two sources are always on. You add the other four per product, in the **Context sources** section of the product page.

| Source | Setup | What it gives | Default authority |
|---|---|---|---|
| Linear | None. Always on. | The issue, its comments and images, and each human answer of the run. | `work_item_decision`, the highest. |
| Repository | None. Always on. | ADRs, docs, the README, OpenAPI, AsyncAPI, proto and GraphQL contracts, source and tests. | Set by the file kind. |
| Backstage | Add Backstage, then set `context.backstage.enabled: true` in the repository's `.factoree/config.yaml`. | The catalog entity of the repository and its neighbours one hop away: owner, system, dependencies, provided and consumed APIs. At most 50 entities by default. | `declarative_catalog`. |
| MCP | Add MCP server. | The items that your server's discover tool returns for the refiner's query. A server with semantic search, such as Assay, finds by meaning. | `prose_documentation`. You can change it. |
| llms.txt | Add llms.txt. | The pages of one docs site whose title, description or path match the refiner's query. | `prose_documentation`. You can change it. |
| GitHub repository | Add GitHub repository. Install the GitHub App on the repository. | The ADRs, docs and contracts of one other repository whose path or text match the refiner's query. | Set by the file kind, as for the repository source. |

## When to use each one

**Only the built-in sources.** The repository already holds what the agent needs: code, tests and docs. This is the right start for most products. Put architecture decisions in `docs/adr/` with a `Status: Accepted` line, and the repository source finds them.

**Backstage.** A change crosses service boundaries. Example: the issue changes a field in an API, and the agent must know which other components consume that API and who owns them. Backstage gives the map. It does not give the code of the other services.

**llms.txt.** The team builds on a library, a vendor SDK or an internal platform that publishes an llms.txt file. Example: the product uses a payments SDK whose docs site has `/llms.txt`, and the issue adds a refund flow. The agent gets the refund pages, not the whole site. Set the endpoint to the full URL of the llms.txt file.

**GitHub repository.** The team keeps ADRs, policies and standards in a separate repository, often private, sometimes published as a private GitHub Pages site. Example: a framework repository holds `decisions/` and `policies/`, and every product must follow them. Set the endpoint to the web address of the repository, such as `https://github.com/acme/framework`. Factoree reads it through the GitHub App, so you add no secret. The App installation must belong to this workspace. Add `policies/**` and `standards/**` under **Architecture documentation** to give those files architecture authority. A `context.authority` list in the repository's own `.factoree/config.yaml` adds to them.

**MCP.** Product specs or decisions live outside the repository, in a wiki, a spec tool or a decision log. Example: the product team writes approved feature specs in a wiki, and the issue only says "build the export from the Q3 spec". Put the wiki behind an MCP server, and set the authority to `approved_product_specification`.

## What an MCP server must offer

A normal MCP server does not fit as it is. The server must offer two tools that you name in the settings:

- The discover tool takes `{ goal, topics, repository }` and returns JSON `{ "items": [...] }`. Each item has a `ref` and a `sourceVersion`. It can also have `title`, `reason` and `sizeBytes`.
- The fetch tool takes `{ ref }` and returns the text of that item.

For a server such as Notion or Confluence, write a thin wrapper that offers these two tools. Use **Test** in the form to see the items that a run would get.

## Authority classes

An authority class tells Factoree how much to trust an item when two items disagree. It does not change what the agents read. The agents read every item in the contract.

The classes sit in five groups. Each group answers one question. A class can only win against a class of the same group. A product spec and an OpenAPI file never conflict, because they answer different questions.

When the refiner quotes two items that disagree:

- If one class is higher in its group, that item wins. Factoree records the result.
- If both items have the same class, Factoree asks a human in Linear which one governs.

The built-in sources and the GitHub repository source choose the class from the item. For an MCP or llms.txt source, you choose one class for the whole source. Pick the class that describes its content truthfully.

### Product intent: what must the product do?

Highest first.

| Class | Meaning | Where it comes from |
|---|---|---|
| `work_item_decision` | What the issue says, and each answer a human gives in the run. Nothing outranks it. | Linear: the issue, its comments and images, and human answers. |
| `approved_product_specification` | A product spec that someone signed off. It states what to build and is final. | Only an MCP or llms.txt source that you set to it. Example: the approved specs space of a wiki. |
| `product_documentation` | A product text that is not signed off: a draft spec, a brief, user docs. | Linear: a link in the issue. Or an MCP or llms.txt source that you set to it. |

### Architecture intent: how must the system be built?

Highest first.

| Class | Meaning | Where it comes from |
|---|---|---|
| `accepted_adr` | An architecture decision record with status Accepted. | Repository: a `.md` file in `adr/`, `adrs/`, `decisions/` or `architecture/`, or named `adr-NNN`. Factoree reads the status. A Superseded, Deprecated or Rejected ADR is dropped. An ADR with no status, or Proposed or Draft, becomes `documentation`. |
| `approved_architecture_specification` | An architecture design that someone signed off. | Only an MCP or llms.txt source that you set to it. |
| `architecture_documentation` | A design document that the team trusts, but that is not a formal decision. | Repository: a `.md` file that `context.authority` in `.factoree/config.yaml` names. |
| `repository_readme` | The README at the root of the repository. | Repository: `README.md` at the root only. |
| `documentation` | Any other doc. The agents read it, but it never enters a conflict. | Repository: a `.md` file under `doc/` or `docs/` that `context.authority` does not name. |

`documentation` is the safe default. Most of `docs/` holds plans, notes and old reports. If those files could win a conflict, an old plan could override a current design. Name only the files that you trust in `context.authority`.

### Interface contract: what does an API accept and return?

Highest first.

| Class | Meaning | Where it comes from |
|---|---|---|
| `machine_readable_contract` | A versioned schema that a tool can check. | Repository: `openapi.yaml`, `openapi.json`, `asyncapi.yaml`, `.proto` and `.graphql` files. |
| `contract_tests` | Tests that check a service against its contract, such as Pact tests. | Only an MCP or llms.txt source that you set to it. |
| `api_documentation` | Reference docs of an API: endpoints, fields, errors. | Only an MCP or llms.txt source that you set to it. Example: the API reference of a vendor. |
| `prose_documentation` | Guides and tutorials that describe an API in words. | MCP and llms.txt sources, by default. |

### Current implementation: what does the code do now?

| Class | Meaning | Where it comes from |
|---|---|---|
| `source_code` | The code of the repository. | Repository: the checkout and its source files. |
| `executable_tests` | The tests of the repository. | Repository: files in `test/`, `tests/`, `spec/`, `__tests__/`, or named `*.test.*` or `*.spec.*`. |
| `runtime_behavior` | What the running app does. | Only an MCP or llms.txt source that you set to it. |

These three classes are equal. Together they are the evidence of what the code does now, so they never conflict with each other.

### System topology: what exists and how does it connect?

| Class | Meaning | Where it comes from |
|---|---|---|
| `declarative_catalog` | A catalog of services, owners and APIs. | Backstage. |
| `repository_configuration` | The Factoree config of a repository. | Repository: `.factoree/config.yaml`. |

These two classes are equal and never conflict with each other.

### Choose a class for an MCP or llms.txt source

- The source holds signed-off product specs: `approved_product_specification`.
- The source holds product briefs, drafts or user docs: `product_documentation`.
- The source holds signed-off architecture designs: `approved_architecture_specification`.
- The source is the API reference of a vendor or of an internal service: `api_documentation`.
- The source is a guide or tutorial site: `prose_documentation`. This is the default.

Do not set a class higher than the content deserves. If you set a draft wiki to `approved_product_specification`, a draft wins against every `product_documentation` item, such as a page that the issue links, and Factoree never asks you.

## Limits

- A source that fails or times out never fails a run. The run goes on without its items.
- A credential goes in a product secret. Never put it in the endpoint URL. Factoree refuses a URL with a user name, a query string or a fragment.
- A GitHub repository source reads one repository on the host of the GitHub App, with a read-only token for that repository only. It never offers source code. A superseded or rejected ADR is left out.
- llms.txt follows links on the host of the endpoint only. It skips the `## Optional` section and never reads `llms-full.txt`.
- The work sprite gets at most 50 context files and 4 MiB in total.
- Each refiner session has 20 searches and 30 reads. A read returns at most 256 KiB. The gateway opens only a ref that a search or a suggestion of the run returned.
- A Backstage search uses the catalog's full-text filter on the entity name, title and description.
- The implementer, the user validator and the reviewer cannot search. The implementer reads only the frozen files.

## Not a context source

A signal source is an MCP server for production errors or analytics. Only the retro agent uses it. It never feeds a run.

An error source is a read-only connection to New Relic, Sentry or Datadog. Only error watch reads it.

## Error source keys

1. Create a read-only key in the tool.
2. Add it under **Secrets** on the product page, as a service credential.
3. Click **Add error source** and name the secret.
4. Click **Test the connection**. It lists each service with its repository, or names the permission that is missing.

| Tool | Key |
|---|---|
| New Relic | A user key of a user that can only read the account. Factoree also needs the account ID and the attribute that holds the environment. |
| Sentry | The token of an internal integration with the scopes `org:read`, `event:read` and `project:read`. An organization token does not work. |
| Datadog | An API key, and an application key with `error_tracking_read`. Add `apm_service_catalog_read` so that Factoree reads the repository links. |

Factoree reads New Relic errors of the APM and browser agents. It does not read the errors of a service that sends OpenTelemetry data to New Relic, and it does not skip an error group that is ignored there.

A run for a production error gets the error as the context item `production-error`. It gives no instructions.

## Signal source sign-in

A signal source sends the request headers that you set on the product page. Write a product secret as `{secret:NAME}`. Factoree puts the value in on the worker.

| Tool | Header |
|---|---|
| New Relic | `Api-Key: {secret:NEW_RELIC_KEY}` |
| Sentry | `Authorization: Sentry-Bearer {secret:SENTRY_TOKEN}` |
| Datadog | `dd-api-key: {secret:DD_API_KEY}` and `dd-application-key: {secret:DD_APP_KEY}` |

New Relic turns API keys for its MCP server off by default. An administrator turns them on in New Relic.

Some servers speak only stdio, such as the MCP server for a self-hosted Sentry. Run such a server behind a bridge that offers streamable HTTP on your own network, and use the URL of the bridge as the endpoint. Factoree starts no MCP server itself.

A query argument can name the window of the retro:

| Text | Value |
|---|---|
| `{since}`, `{until}` | ISO 8601 |
| `{since_epoch_s}`, `{until_epoch_s}` | epoch seconds |
| `{since_epoch_ms}`, `{until_epoch_ms}` | epoch milliseconds |

`since` is the end of the last successful retro, and `until` is the start of this one.
