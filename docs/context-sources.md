# Context sources

This page tells you what each context source of a product gives the agents, when to add one, and what each authority class means.

## What a context source does

Before the refiner starts, Factoree asks each source of the product for items that match the run. It ranks the items, freezes them in the context contract, and writes each one as a file in the work sprite. Only the refiner and the implementer read these files. The user validator and the reviewer never get them, because they judge the result fresh.

Two sources are always on. You add the other four per product, in the **Context sources** section of the product page.

| Source | Setup | What it gives | Default authority |
|---|---|---|---|
| Linear | None. Always on. | The issue, its comments and images, and each human answer of the run. | `work_item_decision`, the highest. |
| Repository | None. Always on. | ADRs, docs, the README, OpenAPI, AsyncAPI, proto and GraphQL contracts, source and tests. | Set by the file kind. |
| Backstage | Add Backstage, then set `context.backstage.enabled: true` in the repository's `.factoree/config.yaml`. | The catalog entity of the repository and its neighbours one hop away: owner, system, dependencies, provided and consumed APIs. At most 50 entities by default. | `declarative_catalog`. |
| MCP | Add MCP server. | The items that your server returns for the run. | `prose_documentation`. You can change it. |
| llms.txt | Add llms.txt. | The pages of one docs site whose title, description or path match the run's topics. At most 5 pages by default. | `prose_documentation`. You can change it. |
| GitHub repository | Add GitHub repository. Install the GitHub App on the repository. | The ADRs, docs and contracts of one other repository whose path or front-matter title match the run's topics. At most 5 files by default. | Set by the file kind, as for the repository source. |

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
- The agent cannot query a source live in its session. It reads only the frozen files.

## Not a context source

A signal source is an MCP server for production errors or analytics. Only the retro agent uses it. It never feeds a run.
