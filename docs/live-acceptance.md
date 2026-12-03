# Live acceptance

SDD section 66 requires live proof of Factoree. `docs/specs/live-matrix.md`
splits that proof into rows. [docs/build/live-matrix.md](build/live-matrix.md)
lists each "How I know it works" line of each spec that needs a real service,
with its state and its evidence.

A row is `auto` or `by hand`. `just live` runs the `auto` rows as seven named
scenarios. A human runs each `by hand` row once, and again when its spec
changes. A feature with a row that is not `passed` shows "Preview" in the UI
and in the README.

Read the whole document before you start a scenario.

## What a scenario does

A scenario drives the install at `LIVE_FACTOREE_URL`. It does not start a
worker. A second worker takes the same Linear and GitHub events as the install.

A scenario acts as the human. It creates and delegates Linear issues, reviews
and comments on GitHub pull requests, and merges and pushes with the driver
token. It reads Factoree's records through the administration API with
`LIVE_FACTOREE_API_KEY`. It does not read the install database.

Each scenario runs in this order:

1. The pre-check. The scenario reads every key, account and fixture that it
   uses. A missing item prints `BLOCKED_EXTERNAL`, the scenario and the item,
   and the scenario stops before it creates an issue or moves a branch.
2. The reset. The scenario moves the `main` branch of each of its fixtures to
   the tag `live-base` with the driver token.
3. The body. The scenario does its steps and records one verdict per row.
4. The cleanup. The scenario stops each of its runs that has not ended, closes
   every open pull request of its fixtures, deletes their branches and cancels
   its issues. The cleanup runs after a failure too.
5. The rows. The scenario prints one matrix row per line that it checks, with
   its evidence.

A human starts each scenario. No schedule runs a scenario, because each pass
costs model and sandbox time.

## The release check

`just live` reads `GET /version` of the install at the end of each scenario.
A row reads `passed` only when all of these are true:

- The check of the row held.
- The profile is `full`.
- The version is a release, such as `0.34.0`, or a release candidate, such as
  `0.34.0-rc.1`.
- The tag `v<version>` on `origin` names the commit that `GET /version`
  reports.
- The version did not change during the scenario. Only `drain-upgrade`
  changes it on purpose.

On any other build, the scenario prints each row as `not run` and states why.
A pass on a branch build proves the branch, not a release.

## Paste the rows

A scenario prints its rows under the section heading of their spec:

    ## pr-review-merge-and-deploy
    | 2 | A human "request changes" review asks for a rename. ... | passed | auto | pr-follow-up | 2026-12-10 | 0.34.0-rc.1 | FAC-120, alternayte/factoree-live-fixture#14 | 3f1c… |

Replace the row with the same `#` in that section of
`docs/build/live-matrix.md`. Then run `npm run gen`, which writes the preview
features of the UI and the README. Commit the three files in one pull request.

The last column is the git blob hash of the spec at the pass.
`checks/live-matrix.sh` runs in `npm run lint`. It fails when a spec changes
after a pass of one of its rows. Set each such row to `not run`, clear its pass
columns, and run the row again.

## Profiles

`FACTOREE_LIVE_PROFILE` selects the profile.

| Profile | Command | Sandbox provider of the install | Fills a row |
| --- | --- | --- | --- |
| `full` | `just live`, `just live <scenario>` | Fly Sprites, Kiln or E2B | Yes |
| `sprite` | `just live-sprite` | Fly Sprites | No |
| `local` | `just live-local` | local | No |

`full` is the default. An unknown value throws. `just live-sprite` and
`just live-local` run the `first-run` scenario only. They prove the scenario
code against a development install. **They are NOT SDD section 66 proof.**

The scenario reads the sandbox provider from `GET /admin/sandbox-providers`:
the first enabled provider by priority. It reads the sandbox image from
`GET /admin/install-settings`.

| Name | Requirement |
| --- | --- |
| `install.sandbox.provider` | `fly-sprites`, `kiln` or `e2b` for `full`. `fly-sprites` for `sprite`. `local` for `local`. |
| `install.sandbox.apiKey` | The provider holds a key. Not for `local`. |
| `install.sandbox.url` | The Kiln host. Only for Kiln. |
| `install.sandbox.image` | The sandbox image by digest. Only for Kiln and E2B. |

## The environment

`just live` reads `.env`. `.env.example` holds every name.

| Name | Scenarios | Value |
| --- | --- | --- |
| `LIVE_FACTOREE_URL` | all | The public URL of the install, such as `https://factoree.example.com`. |
| `LIVE_FACTOREE_API_KEY` | all | A `fct_` key from the API keys page of the install. Its owner must be a Linear admin of the live workspace. For `drain-upgrade`, its owner must also be an operator admin. |
| `LIVE_LINEAR_API_KEY` | all | A personal API key of the Linear workspace. |
| `LIVE_LINEAR_TEAM_ID` | all | The id of the Linear team of the fixture product. It must not be the team of a real product, such as FAC. |
| `LIVE_GITHUB_TOKEN` | all | The driver token. It writes to every fixture repository and bypasses their rulesets. |
| `LIVE_GITHUB_WRITE_TOKEN` | `pr-follow-up` | A token of a second GitHub account with write access to `alternayte/factoree-live-fixture`. |
| `LIVE_GITHUB_READ_TOKEN` | `pr-follow-up` | A token of a third GitHub account with read access only to `alternayte/factoree-live-fixture`. |

The install keeps its own Linear and GitHub credentials. The driver token is a
different credential from the tokens that the Factoree GitHub App mints. Never
write a real key into a document or into a command that you paste somewhere
else.

## The fixtures

A scenario merges pull requests and fails deploys. It must never touch a real
product. Create these items once.

### Linear

1. A Linear team for the live scenarios. Put its id in `LIVE_LINEAR_TEAM_ID`.
2. The label `live-l3` in that team.
3. The Factoree Linear app installed in the workspace.

### The install

1. One product on that team, active, at the default autonomy `L4`.
2. The risk cap `live-l3: L3` on that product.
3. One enabled `backstage` context source and one enabled `mcp` context source
   on that product. `first-run` needs them, because SDD section 66 names a
   Backstage catalog and an MCP source. Create each with
   `POST /admin/products/:id/context-sources`.
4. An API key. Put it in `LIVE_FACTOREE_API_KEY`.

### GitHub

Install the Factoree GitHub App on each repository below. Give the driver
account write access to each repository and a bypass of each ruleset, so the
reset can force `main` to `live-base`.

1. `alternayte/factoree-live-fixture`.
   - A `.factoree/config.yaml` that names the fixture product, so the product
     holds the repository. Accept it on the product page.
   - A CI workflow that reports one check on each pull request.
   - A ruleset on `main` that requires that check.
   - "Allow auto-merge" on.
   - `.github/workflows/deploy.yml`: on each push to `main`, a job that
     deploys to the GitHub environment `production`, and fails when the commit
     holds the file `.fail-deploy`.
   - A file `status.json`, which the consumer reads.
   - The tag `live-base` on the commit that holds all of the above.
2. `alternayte/factoree-live-fixture-consumer`.
   - A `.factoree/config.yaml` that names the fixture product. Accept it on the
     product page.
   - A script `status.sh` that reads `status.json` of
     `alternayte/factoree-live-fixture`, and a README sentence that says so.
     The refiner cites that sentence as the provider-to-consumer edge.
   - The tag `live-base`.
3. `alternayte/factoree-live-fixture-bare`.
   - No `.factoree/` directory.
   - An app that calls one external HTTP API, so its setup needs a fake.
   - The tag `live-base`.

Each GitHub account of `pr-follow-up` needs its access on
`alternayte/factoree-live-fixture`: write for `LIVE_GITHUB_WRITE_TOKEN`, read
only for `LIVE_GITHUB_READ_TOKEN`.

## The scenarios

`just live` runs every scenario in the order below. `drain-upgrade` runs first,
because it needs the install on the previous release. The others then run on
the candidate.

| Scenario | Steps | Rows |
| --- | --- | --- |
| `drain-upgrade` | Starts with the install on the previous release. Opens a run, turns on drain mode, and delegates a second issue. Waits for the open run to finish. Prints "Deploy the release candidate now" and waits until `GET /version` changes. Then checks that drain mode ended and that the held run started on the candidate within a minute. Lines 1 and 2 pass for the previous release, line 4 for the candidate. A failure turns drain mode off while the install still runs the previous release. The scenario refuses to start when the install already runs the newest tag. | drain-mode 1, 2, 4 |
| `first-run` | The SDD section 66 scenario. Delegates one issue at L3, waits for the pull request, and checks each SDD section 67 live fact from the run record, the Proof Pack in Linear and the pull request in GitHub. | run-speed 10, proof-pack-and-visual-evidence 6, agent-session-usage-and-hangs 2 |
| `setup-fresh` | Starts a setup run on `alternayte/factoree-live-fixture-bare`, and checks its pull request and its report. It refuses to start while a setup of that repository is active. | repository-setup-and-services 1 |
| `pr-follow-up` | Opens a pull request at L3. The write account asks for a rename in a "request changes" review and in a mention, and asks a question. The read account mentions Factoree and gets no run. | pr-review-merge-and-deploy 2, pr-feedback-loop 6 and 7, live-matrix 2 |
| `bring-current` | Opens a pull request at L3, then pushes a conflicting commit to `main`. Checks that the pull request holds `main` again and merges cleanly. | pr-review-merge-and-deploy 4 |
| `change-set` | Delegates one issue that names the provider and the consumer. Checks the two linked pull requests, then merges the provider and the consumer and checks when the issue moves to Done. | change-sets 1, 6 |
| `l4-merge-deploy` | Delegates one issue at L4, waits for the auto-merge and the `production` deploy. Delegates a second issue that adds `.fail-deploy`, waits for the failed deploy, and replies "revert this". | pr-review-merge-and-deploy 8, 9, egress-honesty-and-issue-status 5 |

An `auto` row runs on these fixtures. The fixtures stand in for the
repositories that a line names, such as c-dash or anthology.

## Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | Every scenario passed. |
| 1 | A scenario failed. |
| 78 | No scenario failed, and a scenario was blocked: `BLOCKED_EXTERNAL`. |

`BLOCKED_EXTERNAL` is not equivalent to `DONE`. See SDD section 66. A blocked
row is not a pass.

## How the command runs

`npm run acceptance:live` runs `tests/live/live.ts` with the Node.js 24
built-in TypeScript support. `tests/live/path-alias-loader.mjs` resolves the
`~/` import alias. The repository has no `tsx` and no `ts-node` dependency.

## Troubleshooting: disk space

Docker can hold a large amount of reclaimable disk space in build cache. If
the disk fills, run `docker builder prune` first. This reclaim is safe.

**Warning.** Do not run `docker volume prune`. It can destroy data belonging
to other projects on this machine, not only Factoree data.

`just down` stops the local PostgreSQL container and keeps the named volume
`factoree_postgres_data`. Only `just nuke` deletes that volume, and it prints
a warning before it does.

## Troubleshooting: missing GitHub App installation

A run can fail at the last step, after refinement, context resolution,
validation, implementation, verification, and review already ran, with a
configuration error naming the GitHub App installation. The target
repository carries no installation, or the installation was removed.

To add the repository to an installation that is already bound, add it in the
GitHub App settings. Discovery reads it from the `installation_repositories`
event.

A new installation has a new id. Before setup completes, GitHub returns to
`/setup/github/installed`, and Factoree binds the installation to the Tenant.
After setup completes, `/setup` refuses the call. Bind the new installation
with the admin API instead:

    curl -s -X PUT "$API_BASE/admin/github-installations" \
      -H "Authorization: Bearer <API_KEY>" \
      -H "Content-Type: application/json" \
      -d '{
        "linearWorkspaceId": "<LINEAR_WORKSPACE_ID>",
        "githubInstallationId": "<GITHUB_INSTALLATION_ID>",
        "accountLogin": "<GITHUB_OWNER>"
      }'

The Workspaces screen shows the GitHub installations of each workspace.
