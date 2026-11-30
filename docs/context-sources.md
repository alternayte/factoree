# Context sources

This page tells you what each context source of a product gives the agents, and when to add one. For the full design, read SDD §17 to §23 in `docs/factoree-sdd.md`.

## What a context source does

Before the refiner starts, Factoree asks each source of the product for items that match the run. It ranks the items, freezes them in the context contract, and writes each one as a file in the work sprite. Only the refiner and the implementer read these files. The user validator and the reviewer never get them, because they judge the result fresh.

Two sources are always on. You add the other three per product, in the **Context sources** section of the product page.

| Source | Setup | What it gives | Default authority |
|---|---|---|---|
| Linear | None. Always on. | The issue, its comments and images, and each human answer of the run. | `work_item_decision`, the highest. |
| Repository | None. Always on. | ADRs, docs, the README, OpenAPI, AsyncAPI, proto and GraphQL contracts, source and tests. | Set by the file kind. |
| Backstage | Add Backstage, then set `context.backstage.enabled: true` in the repository's `.factoree/config.yaml`. | The catalog entity of the repository and its neighbours one hop away: owner, system, dependencies, provided and consumed APIs. At most 50 entities by default. | `declarative_catalog`. |
| MCP | Add MCP server. | The items that your server returns for the run. | `prose_documentation`. You can change it. |
| llms.txt | Add llms.txt. | The pages of one docs site whose title, description or path match the run's topics. At most 5 pages by default. | `prose_documentation`. You can change it. |

## When to use each one

**Only the built-in sources.** The repository already holds what the agent needs: code, tests and docs. This is the right start for most products. Put architecture decisions in `docs/adr/` with a `Status: Accepted` line, and the repository source finds them.

**Backstage.** A change crosses service boundaries. Example: the issue changes a field in an API, and the agent must know which other components consume that API and who owns them. Backstage gives the map. It does not give the code of the other services.

**llms.txt.** The team builds on a library, a vendor SDK or an internal platform that publishes an llms.txt file. Example: the product uses a payments SDK whose docs site has `/llms.txt`, and the issue adds a refund flow. The agent gets the refund pages, not the whole site. Set the endpoint to the full URL of the llms.txt file.

**MCP.** Product specs or decisions live outside the repository, in a wiki, a spec tool or a decision log. Example: the product team writes approved feature specs in a wiki, and the issue only says "build the export from the Q3 spec". Put the wiki behind an MCP server, and set the authority to `approved_product_specification`.

## What an MCP server must offer

A normal MCP server does not fit as it is. The server must offer two tools that you name in the settings:

- The discover tool takes `{ goal, topics, repository }` and returns JSON `{ "items": [...] }`. Each item has a `ref` and a `sourceVersion`. It can also have `title`, `reason` and `sizeBytes`.
- The fetch tool takes `{ ref }` and returns the text of that item.

For a server such as Notion or Confluence, write a thin wrapper that offers these two tools. Use **Test** in the form to see the items that a run would get.

## Authority

Each item has an authority class. When the refiner quotes two items that disagree, the higher class wins. When both items have the same class, Factoree asks a human. The ladders:

- Product intent: `work_item_decision` > `approved_product_specification` > `product_documentation`.
- Architecture intent: `accepted_adr` > `approved_architecture_specification` > `architecture_documentation` > `repository_readme`.
- Interface contract: `machine_readable_contract` > `contract_tests` > `api_documentation` > `prose_documentation`.

Classes in different ladders never conflict. Give an MCP or llms.txt source a higher class only when its content is approved. If you rank a draft wiki as `approved_product_specification`, it beats the README.

In the repository, only ADRs and the files that `context.authority` in `.factoree/config.yaml` names carry architecture authority. Other files under `docs/` are `documentation`. The agents read them, but they never enter a conflict.

## Limits

- A source that fails or times out never fails a run. The run goes on without its items.
- A credential goes in a product secret. Never put it in the endpoint URL. Factoree refuses a URL with a user name, a query string or a fragment.
- llms.txt follows links on the host of the endpoint only. It skips the `## Optional` section and never reads `llms-full.txt`.
- The work sprite gets at most 50 context files and 4 MiB in total.
- The agent cannot query a source live in its session. It reads only the frozen files.

## Not a context source

A signal source is an MCP server for production errors or analytics. Only the retro agent uses it. It never feeds a run.
