# Live matrix

Amends SDD §66 (live acceptance test) and §67 (live proof), `docs/specs/release-0-1-0.md` (live check), DI-12.9, DI-12.10 and DI-14.56.

## What it does
`docs/build/live-matrix.md` lists each "How I know it works" line of each spec that needs a real service, with its state and its evidence. `just live <scenario>` runs one named scenario against the install, and `just live` runs all of them in order. A human starts each scenario on a release candidate. The core paths run as automated scenarios, and the other rows run by hand once and again when their spec changes. A feature with a row that has not passed shows "Preview" in the UI and in the README.

## Decisions
- A matrix row holds the spec, the line, the state (`passed`, `not run`, `blocked external`), the mode (`auto` or `by hand`), and for a pass the date, the release, the run or pull request, and the git blob hash of the spec at the pass. — One list in one place replaces the "Open:" and "Not run live:" lines of `handover.md`.
- The automated scenarios are `first-run` (the current SDD §66 scenario), `pr-follow-up`, `bring-current`, `l4-merge-deploy`, `change-set`, `drain-upgrade` and `setup-fresh`. — These paths are core and break with no notice when GitHub or Linear changes.
- Every other row is `by hand`. The restore drill of `docs/specs/operations-and-key-rotation.md` is one of them. — An automated scenario per row costs more than the rows break.
- `checks/live-matrix.sh` fails when a `passed` row records a spec blob hash that differs from the spec file now. The fix sets the row to `not run`. — "Again when the spec changes" then needs no one to remember it.
- A scenario runs only when a human starts it. No schedule runs it. — Each pass costs model and sandbox time.
- `just live` reads `GET /version` of the install. A pass fills a row only when the version is a tagged release or release candidate and the commit is the commit of that tag. — A pass on a branch proves the branch.
- The scenarios drive the existing install at `LIVE_FACTOREE_URL`, not a local worker. — A second worker takes the same Linear and GitHub events.
- A scenario acts as the human does, through Linear and GitHub, and asserts from Factoree's records through the administration API with `LIVE_FACTOREE_API_KEY`. — The install database is not reachable from the operator's machine, and the API is the record a human reads.
- The `FACTOREE_DATABASE_URL`, `FACTOREE_TEMPORAL_*` and `install.*` requirements leave the live check. The scenario reads the sandbox provider from the administration API. — The scenario no longer opens the install database.
- Each scenario first checks every fixture repository, account and key that it uses: the repository exists and the GitHub App reaches it, each GitHub account has its access, the Linear team exists, and the fixture product holds the repositories. — A missing fixture must fail before any cost.
- A scenario with a missing item exits 78 and prints `BLOCKED_EXTERNAL`, the scenario and the item. `just live` reports every scenario and exits 78 when any is blocked and none failed. — SDD §66 names the state, and a blocked row is not a pass.
- The fixtures are `alternayte/factoree-live-fixture` and `alternayte/factoree-live-fixture-consumer` in one product of the Linear team `LIVE_LINEAR_TEAM_ID`, not FAC. — A scenario merges and fails deploys, and must not touch a real product.
- `factoree-live-fixture` has a ruleset that needs a passing check and a deploy workflow that fails when a commit carries the file `.fail-deploy`. — `l4-merge-deploy` proves the merge gate and both deploy outcomes.
- The fixture product runs at L4. A risk cap label `live-l3` caps a work item at L3. — One product serves the L3 scenarios and the L4 scenario.
- A second GitHub account with write access and a third with read access act in `pr-follow-up`. — The scenario proves a human decision and its refusal.
- `setup-fresh` uses `alternayte/factoree-live-fixture-bare`, a repository with no `.factoree/`. — A setup run needs a repository with no config.
- Each scenario resets the main branch of its fixtures to the tag `live-base` with the driver token at start. At the end it closes its pull requests, deletes its branches and cancels its issues. — A merge or a conflict from an earlier pass must not change the next pass.
- `drain-upgrade` starts with the install on the previous release. It opens a run, turns on drain mode, and delegates a second issue. It waits until `GET /version` shows the candidate, which the human deploys. It then asserts that the open run finished and the held run started on the candidate. — The upgrade is the deploy of the candidate, and the human does the deploy.
- `just live` prints one matrix row per checked line, with its evidence. The human pastes the rows into the matrix. — A test does not write the docs.
- Each spec in the matrix has a feature slug. `npm run gen` writes the slugs with a row that is not `passed` to `ui/src/generated/preview-features.json` and to the "Preview features" list of the README. `gen-check` fails when they are stale. — The UI and the README promise only what was seen to work.
- Each UI page or setting of a feature names its slug and shows a "Preview" badge while the slug is in the list. — The operator sees the state where the feature is.
- `just live-local` and `just live-sprite` stay for the `first-run` scenario code. Their pass fills no row. — A local pass is not SDD §66 proof.

## Out
- A scheduled run of any scenario.
- New unit, integration or workflow tests.
- Load tests.
- A public status page.
- A cost cap per scenario.

## How I know it works
- `docs/build/live-matrix.md` has a row for each live line of each spec in `docs/specs/`, and `handover.md` has no "Not run live" line.
- `just live pr-follow-up` passes on a release candidate and leaves no open pull request in the fixture.
- `just live pr-follow-up` with no `LIVE_FACTOREE_API_KEY` exits 78 and names the scenario and the key.
- `just live setup-fresh` with `factoree-live-fixture-bare` missing exits 78 before it creates an issue.
- `just live first-run` on an install that runs a branch build prints no row as `passed`.
- An edit of `docs/specs/pr-feedback-loop.md` makes `just verify` fail until its passed rows are `not run`.
- Each row is `passed`, or its feature shows "Preview" in the UI and in the README.
