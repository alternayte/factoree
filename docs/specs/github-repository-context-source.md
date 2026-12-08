# GitHub repository context source

Amends `docs/factoree-sdd.md` §17 and §30, and `docs/specs/external-context-delivery.md`. GitHub issue 199.

## What it does
A product can add a GitHub repository context source. It names one repository that the GitHub App of the tenant can read, such as a private docs or framework repository. Factoree reads the repository through the App with no product secret. It classifies each file as it classifies a reference repository, so an accepted ADR outranks a draft guideline. The matching files freeze as context items with the commit SHA and the path, and the work sprite gets them as context files.

## Decisions
- A new context source kind `github_repository`. The endpoint is `https://github.com/<owner>/<name>` — a product owns its context sources, and the endpoint check already accepts this URL.
- The repository does not have to be a product repository — membership makes a repository a run target with setup runs and warm snapshots, and a docs repository needs none.
- Factoree asks GitHub for the installation of the repository with the App JWT. It accepts the installation only when a `GitHubInstallation` row of the same tenant holds it — the tenant is the boundary, and no tenant reads another tenant's repository.
- The source sets no product secret. Every read uses a read-only installation token for that one repository — SDD §30 forbids a write credential, and a person's token must not reach Factoree.
- Settings: `ref` (default null: the default branch), `paths` (include globs, default all files), `authority` (globs, default none), `maxPages` (default 5, at most 20) and `maxPageBytes` (default 256 KiB, at most 1 MiB) — the same bounds as llms.txt.
- Discover pins `ref` to a commit SHA first. Each item records the repository, the SHA and the path, and the source version is the SHA — the frozen contract then names exactly what the agent read.
- Each file gets its class from `classifyPath`, with the ADR status rules of the repository source. An `.mdx` file counts as Markdown. Superseded, deprecated and rejected ADRs drop out. The source never offers a source-code file or the repository's own `.factoree/config.yaml` — neither describes the product the run changes.
- The authority globs are the union of the row's `authority` and the `context.authority` of the repository's own `.factoree/config.yaml` at the SHA. A Markdown file one of them matches is `architecture_documentation` — one idea covers both, and a docs repository often has no config.
- A Markdown file outside `doc/`, `docs/` and the ADR directories that no authority glob matches is `documentation` — a Starlight content tree has `docs/` in its path, and other layouts still reach the agent.
- Each kept file scores one point for each run topic in its path and in its front-matter `title`. Discover keeps the `maxPages` files with the highest scores, in path order for a tie, and drops a file with a score of zero — SDD §18 forbids unbounded retrieval.
- A file above `maxPageBytes` is skipped. Discover reads the sizes in one batch before it reads any file — a large repository then costs one listing.
- `fetch` reads the file at the recorded SHA and path on a new instance — the work sprite is prepared in another activity.
- Delivery writes the required and reference items to context files as for the other configured sources. The 50-file and 4 MiB caps apply — external content enters the sandbox only as files.
- A missing installation, a repository the App cannot read, and a ref that does not exist are refused at save and on Test. At run time each yields no candidates and the run continues — DI-5.13.
- The admin connection test reports the pinned SHA, the file count per class and the first five kept paths — the operator sees what a run can read.
- The UI context source form gets "Add GitHub repository", with no secret field.
- A GitHub repository source is no link host for a work item link — the GitHub readers already follow links on the GitHub host.

## Out
- A change to the llms.txt source. It keeps its static bearer token.
- Private GitHub Pages sign-in.
- Source-code files of the source repository.
- A map from path to authority class.
- Live access for the agent to the source repository during a session.
- A repository on another GitHub host than the install's GitHub App.

## How I know it works
- Test on a private repository of the tenant's installation returns `ok: true`, the SHA and the class counts.
- Test on a repository that the App cannot read returns `ok: false` and names the repository and the installation fault.
- Test on a repository of another tenant's installation returns `ok: false`.
- A run on factoree-test with the source set to a private docs repository freezes an `accepted_adr` item from it with the SHA and the path, and the work sprite has its context file.
- A Superseded ADR in that repository is not in the context contract.
- A product secret list shows no new secret after the source is added.
