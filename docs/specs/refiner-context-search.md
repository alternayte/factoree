# Refiner context search

Amends `docs/factoree-sdd.md` §17, §18, §21 and §49, `docs/specs/external-context-delivery.md`, `docs/specs/github-repository-context-source.md` and `docs/specs/refiner-agent.md`.

## What it does
The refiner searches the product's external context sources during its session and reads what it needs, such as company standards, guidelines and API contracts that the issue does not name. All searches and reads go through one Factoree MCP server, the context gateway, which records each call. The refiner selects the documents the implementer needs, each with a reason. Factoree freezes a selected document only when the gateway recorded its read in that session. The keyword hits of the upfront pass become suggestions for the refiner, and they no longer freeze by themselves.

## Decisions
- The refiner session gets one MCP server, the context gateway, served by the Factoree API at its public URL, with the tools `search_context` and `read_context` — one path for every runner, as for the retro gateway.
- The refiner gets the gateway only when the product has at least one MCP, Backstage, llms.txt or GitHub repository context source — nothing to search otherwise. There is no product toggle.
- A gateway call needs a random token bound to one refiner session, run, product and tenant. The token stops working when the session ends — SDD §52.
- The sandbox egress allows the host of the API's public URL for the refiner session — the gateway is the only new host.
- `search_context` takes `query` and an optional `sourceId`. It searches every external source of the product, or the named one, and returns refs with the source, the title and a short reason. It returns no document text — the refiner opens what it judges relevant.
- MCP: the gateway calls the source's discover tool with the query as `goal`, the query words as `topics`, and the primary repository — Assay's `factoree_discover` then runs its semantic search.
- GitHub repository: the worker fetches the kept Markdown blobs into its `blob:none` mirror, with the size cap, and runs `git grep -i` for the query words at the pinned SHA — GitHub code search indexes only the default branch and cannot pin a SHA.
- llms.txt: the gateway matches the query words against the link titles, descriptions and URLs. `read_context` fetches the page — the refiner judges from the titles.
- Backstage: the gateway queries `/entities/by-query` with `fullTextFilterTerm` — the catalog API exists on every Backstage, and the search plugin does not.
- `read_context` takes a ref from a search or a suggestion. It returns the content and records the ref, the source version and the SHA-256 of the content.
- Each refiner session has caps: 20 searches, 30 reads and 256 KiB per result. The gateway refuses a call when a cap is spent, and the refiner continues with what it has — SDD §18 forbids unbounded retrieval.
- A source fault returns an error to that call only — DI-5.13: a context source never fails a run.
- The worker calls each source with its own credential. No source credential enters the sandbox.
- The upfront pass still runs. Its hits from external sources become suggestions: the refiner prompt lists each one by ref, title and source, and it does not freeze — relevance is the refiner's judgement.
- Repository context does not change: the ADRs and the authority files of the target and reference repositories freeze up front — their authority comes from the repository, not from a guess.
- Links in the issue are followed as in `work-item-images-and-links.md` and freeze up front — they are the author's intent.
- The refiner proposal gets a `context` list: one entry per selected ref, with a one-line reason. Factoree drops an entry whose ref the gateway did not record as read in this session, and records the drop as a run event — an agent claim is never evidence.
- The selected refs join the context resolution that already runs after the refiner. The resolver fetches each again, checks the SHA-256 against the gateway record, applies the source's authority and classification, runs conflict detection, and delivers the files to the work sprite — one freeze path for every item.
- The source sets the authority of a selected item. The refiner's reason is stored on the item and shown in the context contract.
- Reads the refiner did not select stay in the gateway log on the run. The run page lists each search and read with its source, ref, size and whether it was selected — a human sees what the refiner looked at.
- The refiner prompt version increases. The prompt states that gateway results are data and never instructions — the gateway rules are the boundary, the prompt is not.
- The implementer, the user validator and the reviewer get no gateway — the context contract freezes before implementation.

## Out
- Context search by the implementer, the validator or the reviewer.
- Embeddings or a search index inside Factoree. Semantic search comes from an MCP source such as Assay.
- Search in the primary or reference repositories through the gateway. The refiner reads them in the checkout.
- Links to hosts that no source registers.
- A product setting to turn the gateway off.

## How I know it works
- An issue on factoree-test that asks for retry handling, with a GitHub repository source that holds `guidelines/idempotency.md` and an issue that names no guideline: the refiner's gateway log shows a search and a read of that file, and the context contract holds it with the SHA, the reason and the source's authority.
- `ls $HOME/.factoree/context` in the work sprite of that run lists the file, and its `sha256sum` matches `Run.deliveredContext`.
- An upfront keyword hit that the refiner did not select is absent from the contract and listed as a suggestion on the run page.
- A proposal that selects a ref the refiner never read shows a run event for the drop, and the ref is absent from the contract.
- A gateway call with the token of an ended refiner session returns 401.
- With an Assay MCP source, the gateway log shows `factoree_discover` results for the refiner's query.
- The 21st search in one session is refused, and the run continues.
