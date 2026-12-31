# Docs site

Amends `docs/specs/release-0-1-0.md` (its "Out" list names a docs site).

## What it does
Factoree gets a public documentation site at `https://factoree-docs.pages.dev`. It tells a new reader what Factoree is, shows in detail how it works, and gives an operator every fact needed to install, connect, run and repair it. Screenshots show the real screens and Mermaid diagrams show the flows. A coding agent answers operator questions from the site without the source code.

## Decisions

**Structure**
- Three parts with seven sidebar sections. What it is: Overview. How it works: Concepts. Run it: Get started, Guides, Operate, Troubleshoot, Reference. — A person who evaluates, a person who wants to trust it and an operator ask different questions.
- Overview holds the problem, what Factoree does and does not do, when it fits, a tour in screenshots, and a comparison. Each claim about another product has a source link and the date it was read. — An unsourced comparison goes stale and misleads.
- Concepts follows one ticket from delegation to merge, one page per stage, then covers agent roles, contracts and evidence, sandboxes and egress, repair, the PR loop, setup runs, change sets, retro, error watch, QA sweeps, benchmarks, test reviews, the security model and the architecture. — One example through every page is easier to follow than a new one each time.
- Guides holds one task per page: each integration, each product setting group, each feature that an operator turns on. Troubleshoot starts from what the operator sees: an end reason, a message or a stuck state.
- The site is the only home of the user docs. `operations.md`, `agents-and-runs.md`, `architecture.md`, `context-sources.md` and `repository-readiness.md` move into it, and each link to them changes. `quickstart.md` and `live-acceptance.md` stay, because they are for contributors. README keeps the pitch, the install and a link. — Two copies drift.
- The site describes `main`. A feature page names the release that added it, and shows "Preview" from the generated preview list. — An operator on an older release sees at once whether a page applies.

**Pictures**
- `just docs-shots` starts the real API and UI on its own throwaway PostgreSQL and Temporal, loads an invented demo company, and takes every Factoree screenshot. — One command refreshes them after a UI change.
- The demo data is TypeScript over the Prisma client. — A schema change then fails the type check, not the picture.
- The Linear and GitHub screenshots come from one real run on `alternayte/anthology` in the FAC team of factoree.tennant.dev. The demo data holds the same run. Names, avatars, email addresses and secrets of people are cropped out or covered. — Seeded data cannot show another product's screens.
- A screenshot sits below the step that it shows and is cropped to the part that matters. The first one on a page can show the whole screen. A page has as many as its steps need, and a page without a screen has none. Numbered markers point at controls when a reader must find 3 or more. — This is the common rule of the GitLab, Grafana and GitHub guides.
- Every route of the UI appears in at least one screenshot. Each screenshot has alt text of at most 155 characters, zooms on click, and shows no fact that the text leaves out. — An agent and a screen reader get only the text.
- Screenshots are dark only, because the Factoree UI is. The site itself has a dark and a light theme with the tokens of `ui/DESIGN.md`.
- Diagrams are Mermaid text in the page source, with the same facts in prose beside them. Each Concepts page on a flow, a state or a boundary has one. — An agent reads the source of the diagram.

**Reference**
- `npm run gen` writes these pages from the code, and `gen:check` fails when one is stale: environment variables, image commands, `.factoree/config.yaml` keys, run states, end reasons, metrics, Helm values, GitHub App permissions and events. — A hand-written list of these is wrong after a few releases.
- Each end reason carries its meaning and what the operator does about it, in the code beside the reason. A new reason without them fails the type check.
- `starlight-openapi` renders the HTTP API from `api/openapi.json`. Each operation gets a one-line summary. — 104 of 135 have none today.

**Agents**
- The site serves `llms.txt` with one line per page, `llms-full.txt`, and a Markdown copy of each page at its URL plus `.md`. The copy keeps each diagram as Mermaid and turns each screenshot into its alt text and image URL. Each page links to `llms.txt` and has a "Copy page" menu. — The Markdown copies of Sentry's pages lose their images, and that hides facts from an agent.
- No Markdown copy is longer than 50,000 characters, except generated reference. — Agents cut longer pages.

**Judge**
- `just docs-judge` runs fresh agents through the local `claude` CLI, in 3 checks. It prints a report and exits 1 below the bar. It is not in CI. — It spends model money and needs a sign-in.
- Answer check: an agent that can read only the site answers the questions in `site/judge/questions.yaml`: at least 60 operator and evaluator questions with answer keys, and 6 that the docs cannot answer. A second agent marks each answer. The bar is 90% right, no wrong answer on install, upgrade, backup, keys or security, and "not in the docs" for the 6.
- Truth check: an agent with the source code tries to disprove each statement of each handwritten page. The agent gives each disproved statement a weight. `misleads`: it is false in an ordinary case, a reader who follows it goes wrong, or it is about install, upgrade, backup, keys or security. `exception`: only a rare case differs. The bar is no statement that misleads. The report lists the exceptions. — A second judge found as many rare exceptions as the first, after each one of the first was corrected.
- Page check: a judge sees each page as rendered, with its screenshots, beside a page of the same kind from Linear or Sentry. It marks structure, clarity, picture choice and picture quality. The bar is no "poor" mark.

**Build and host**
- Astro Starlight in `site/` with npm, and the page menu, Markdown route and screenshot component of the sluice site. — One pattern across the owner's projects.
- Cloudflare Pages project `factoree-docs`. — Every sister docs site is on Pages. Cloudflare suggests Workers for new sites, but Pages has no end date and the limits are equal.
- `just docs`, `just docs-dev` and `just docs-deploy` build, serve and deploy the site with the signed-in wrangler. `.github/workflows/docs.yml` builds it on each pull request, checks every link, deploys `main` and comments a preview URL. The deploy steps wait for the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, which only the user can create.
- `checks/readme-version.sh` also covers the version pins in the site.

## Out
- A custom domain, versioned docs, a docs MCP server, translations and video.
- Links from the Factoree UI to the site.
- The developer docs: `docs/factoree-sdd.md`, `docs/specs/` and `docs/build/` stay in the repository.

## How I know it works
- `https://factoree-docs.pages.dev` shows the landing page in the dark and the light theme, on a wide and a narrow screen.
- `/llms.txt` lists every page, and the `.md` copy of a Concepts page holds its Mermaid source and the alt text of each screenshot.
- `just docs-shots` takes every Factoree screenshot again, and `git diff --stat` shows only image files.
- `just docs-judge` passes its 3 checks.
- A person installs Factoree on a clean machine with the site alone, up to the first setup screen.
- A new end reason without a meaning fails `just verify`. A broken link fails the docs workflow.
- The site holds no person's name, email address or key, and does not name factoree.tennant.dev.
