# Changelog

All notable changes to Factoree are in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Factoree uses [Semantic Versioning](https://semver.org/). Before 1.0.0, a minor version can break compatibility.

## [Unreleased]

### Fixed

- The run event of a Not proven round that found no sharper check no longer says that Factoree rejected the round.

## [0.53.1] - 2027-01-01

### Fixed

- A PR proof no longer takes its requirements from a GitHub issue of a repository whose Factoree config is gone.
- The Not proven round tells the validator to add no step that fails on the old code only for a missing file or function. Such a step made a test that asserts nothing read Proven (DI-21.755).

## [0.53.0] - 2027-01-01

### Added

- PR proofs: Factoree proves the requirements of pull requests that it did not open, from a person or from another agent (DI-21.747 to DI-21.754). Each criterion comes from the linked issue, and its check runs on the old code and on the new code. The result is the GitHub check `Factoree proof` and one comment. Turn it on for each repository with "Prove other pull requests" on the new PR proofs page. It starts off.

## [0.52.11] - 2027-01-01

### Added

- The Linear OAuth authorize, token and GraphQL endpoints are read from `FACTOREE_LINEAR_AUTHORIZE_URL`, `FACTOREE_LINEAR_TOKEN_URL` and `FACTOREE_LINEAR_GRAPHQL_URL` (DI-21.746). They default to the production Linear addresses, so the setup and sign-in flows can point at a fake Linear provider.

### Fixed

- The refiner reads the base commit for each criterion and sets `onBase` from what its check actually gives there (DI-21.745). When the base already holds the behaviour, the criterion freezes with `onBase: "passes"` as a regression test, never `fails`; a check whose base result differs from `onBase` proves nothing and needs a human.

## [0.52.10] - 2027-01-01

### Fixed

- A run that fails because the refiner session failed now names the cause in Linear, such as "Insufficient Balance" of the model account (DI-21.743). Before, the message said only "The refiner wrote no proposal", and only the run page showed the cause.
- A check that expects a text in the output of a command now passes when the tool puts colour codes inside that text, as vitest does (DI-21.744). Before, a passed test counted as failed, and the run spent a repair on it.

## [0.52.9] - 2026-12-31

### Changed

- Factoree repeats the check of a waiting QA finding on the current default branch before it creates the issue, when the branch has a new commit (DI-21.741). A defect that is gone becomes Fixed and gets no issue and no run. This also holds for "Create issue" on the QA page, which now answers at once and shows the check while it runs.

### Fixed

- A setup whose agent writes an invalid config no longer fails at once (DI-21.742). The agent gets the message and corrects the config in the same sandbox. Before, a command name such as `ui:lint` lost the whole session.

## [0.52.8] - 2026-12-31

### Fixed

- Factoree resolves a merge conflict in an OpenSpec spec itself (DI-21.739). Before, two open pull requests that added to one spec conflicted, and the follow-up run failed, because no agent may change `openspec/`.
- The numbers "Recovery runs" and "Recovery runs that succeeded" on the Results page open the runs behind them. Before, the link opened the unfiltered list.
- The summary of a pull request keeps a text such as `<n>`. Before, GitHub dropped it as an HTML tag.

## [0.52.7] - 2026-12-30

### Fixed

- A criterion about the state of a service, such as a database row, is checked with the probe of the repository (DI-21.736). Before, the refiner did not know the probes and wrote a shell script of its own. Factoree now also starts the app before each probe check.
- A review is not lost when a medium or low finding names no requirement (DI-21.737). Before, the run ended `REVIEW_UNAVAILABLE`.
- Factoree checks that the shell can parse each command check before it freezes (DI-21.738). Before, a check with an unbalanced quote used the whole repair budget, because no change could pass it.

## [0.52.6] - 2026-12-30

### Fixed

- Factoree runs the verify command `build` on the old code before the checks, as it does on the change (DI-21.729). Before, a check that needs the build output, such as `dotnet test --no-build`, failed on the old code for the missing build, and started a Not proven round.
- A run that waits for a sandbox goes ahead of each run that was delegated later (DI-21.730). Before, a later run could take the slots of a run that just ended.
- A new test that checks nothing no longer reads `Proven` because another edited test fails on the old code (DI-21.731). Factoree runs such a check again on the old code with its own test file only.
- The pull request names each criterion that is Not proven, with its reason (DI-21.732). Before, only the proof pack in Linear named it.
- Factoree runs the commands of a check with `bash` (DI-21.733). Before, it ran them with `sh`, so a check with `set -o pipefail` failed at its first line, and the run spent its repairs on code that no check had tested.
- A QA finding is not `proven` when its check only fails because a selector matches two elements (DI-21.734). Before, such a check could reach the fix run, where no change could pass it.

## [0.52.5] - 2026-12-29

### Fixed

- A .NET repository with no services installs in a Kiln and an E2B sandbox (DI-21.728). Before, `dotnet restore` failed with an `IOException`, because the runtime folder of the sandbox user did not exist.
- The reason of a test review, a QA sweep and an error reproduction whose repository does not start names the error (DI-21.728). Before, a long install log pushed the error out.
- The refiner of a PR follow-up run reads which files a person added, and proposes nothing that removes one (DI-21.727). Before, the design record could say that Factoree removes a file that the change keeps.

## [0.52.4] - 2026-12-29

### Fixed

- The implementer, the reviewer and Sayso read which files a person added to the pull request (DI-21.726). Before, a review could call such a file unrequested. The repair then removed the file, and the run failed.
- The protection of a file that a person added stays after Factoree pushes to the pull request (DI-21.726).

## [0.52.3] - 2026-12-29

### Fixed

- A repair of a failed CI check does not delete a file that a person pushed to the pull request (DI-21.724). Factoree gives a patch without that file back to the implementer. Before, the repair could remove the file, and the check passed because the work of the person was gone.
- A follow-up run on a pull request is not refused for a credential that a person pushed there before (DI-21.283).
- One lost request to E2B does not end an agent session (DI-21.725). Factoree repeats a file call to the sandbox on a transient failure, as it does on Kiln.

## [0.52.2] - 2026-12-29

### Changed

- A QA sweep proves a crash that the app catches itself, such as a page that shows "Something went wrong!" (`docs/specs/caught-crash.md`, DI-21.720). The browser console must hold the error, and the same step must fail in all 3 runs. Before, the sweep called it "Not reproduced".
- A QA finding whose steps fail with no sign of a broken app has the result "Step failed" and names the step (DI-21.721). Before, it said "Not reproduced".

### Fixed

- The fact that a person gave in Linear stays with the work item (DI-21.722). The pull request and the design record name the question and the answer, and each follow-up run gets them. Before, a review app and the reviewer of the follow-up run could call the value invented, and the follow-up run failed.
- The `Factoree` check of a pull request names a CI check that failed for a reason outside the change until that check passes (DI-21.723). Before, a later review hid it, and after a passed re-run it still asked a person to run the check again.

## [0.52.1] - 2026-12-29

### Fixed

- The explorer of a QA sweep reads the text of a page error (DI-21.716). Before, `agent-browser errors` printed an empty line for it, so a sweep missed a page that broke and still looked fine.
- A criterion that the ticket states in bold, in code marks or with a link freezes (DI-21.717). Before, Factoree could drop it and list it under "Not built", because its quote left out the Markdown.
- A spec change that drops a scenario of an existing requirement goes back to the refiner (DI-21.718). Before, OpenSpec refused it after the implementation, and the run failed.
- A recovery run gets the facts that a person already gave (DI-21.719). Before, it could ask for the same fact again in other words.

## [0.52.0] - 2026-12-28

### Changed

- A run that waits for an answer in Linear gives back its run slot and its sandbox slots (`docs/specs/waiting-slot.md`, DI-21.714 and DI-21.715). After the answer it goes ahead of each run that was delegated later. Before, two open questions could stop all work of a product for up to 24 hours. The database gets one new column.

## [0.51.3] - 2026-12-28

### Changed

- A QA finding that goes against a doc becomes a fault when the app answers 500 or more in all 3 runs (DI-21.713). Factoree then creates its issue by itself. Before, it waited for a person.

## [0.51.2] - 2026-12-27

### Fixed

- A preview starts when an outgoing connection of the sandbox holds port `preview port + 30000` (DI-21.712). Before, the preview proxy could exit, and the run ended VALIDATION_BLOCKED. The reason now holds the error of the proxy.
- A QA sweep keeps a finding that cites the README or a doc (DI-21.711). Before, Factoree looked for the file at the place where the explorer saw its copy, did not find it, and dropped the finding.

## [0.51.1] - 2026-12-27

### Fixed

- A QA sweep repeats a defect behind a sign-in as the account that found it (DI-21.708). Before, each repeated API request was signed out, so a real defect read as "not reproduced". An API check of a run can sign in the same way.
- The QA page says for each sweep what Factoree left out, such as a finding that cites a text it could not find, with the reason (DI-21.710).
- When Linear does not let Factoree create the label of an issue, the page of the QA finding says so and names the label to create (DI-21.709). Before, the finding got no issue, and only the worker log said why.
- A follow-up run on an older pull request no longer replaces the warm snapshot of the default branch (DI-21.707). Before, every later run on the default branch started cold until the next change to a dependency file.

## [0.51.0] - 2026-12-27

### Added

- A run asks in Linear for a fact that only a person has, such as a phone number, and continues with the reply (`docs/specs/missing-facts.md`, DI-21.701 and DI-21.702). Before, Factoree took "a person must supply it" as the answer and built nothing.
- When a CI check fails for a reason that no change repairs, such as a full preview host, Factoree changes nothing and quotes the line of the log on the pull request and in Linear (`docs/specs/outside-failures.md`, DI-21.706). Before, it could edit the CI workflow as the repair.

### Fixed

- Archived OpenSpec changes no longer push tests, contracts and source files out of the context that a run reads first (DI-21.703).
- A QA sweep whose sessions gave no result says so on the QA page, with the reason (DI-21.704). Before, it read as finished with nothing explored.
- A follow-up run for a failed CI check no longer repairs a warning of that check: it reads only the errors, and the log up to the last error (DI-21.705).

## [0.50.7] - 2026-12-27

### Added

- A browser check can prove that something is no longer on the page, with the step `expectHidden` (DI-21.698). Before, such a check looked only at the rest of the page and ended "Not proven".

### Fixed

- A follow-up run on an open pull request no longer marks a check "Not proven" because the pull request already holds the repair (DI-21.695). The refiner now compares with the base commit.
- A change of test files only no longer marks a command check "Not proven" because the base sprite already holds the changed test files (DI-21.696). Factoree runs that check again with their base version.
- The validator no longer expects a number of tests in the output of a test runner (DI-21.697). `node --test` counts each test file as a test, so a correct change could spend a repair.
- The run page shows each decision that Factoree took without a person, with its reason, such as the commit type (DI-21.699).
- The implementer writes a test in the file that the validation contract names (DI-21.700). Under another name the base run could not find it, and the proof pack said "Base did not run".

## [0.50.6] - 2026-12-27

It needs no drain mode and holds no migration.

### Changed

- When the old code does not build with the new test files, Factoree runs each check that must pass there again without those files (DI-21.693). Before, such a check read "Not proven" and the pull request could be a draft for no reason.
- The evidence of a check holds the text of its setup commands (DI-21.694).

### Fixed

- A check that the validator rewrote in the "Not proven" round can no longer remove or change a file of the change (DI-21.692). Factoree puts the file back and rejects the round. Before, the run failed with `PUBLICATION_FAILED`.

## [0.50.5] - 2026-12-26

It needs no drain mode and holds no migration.

### Fixed

- opencode no longer installs its plugin package at the start of a session in a sandbox (DI-21.691). That install could hold a full core and more than 1.5 GB for minutes, so a session was killed or wrote no output.

## [0.50.4] - 2026-12-26

It needs no drain mode and holds no migration.

### Fixed

- An implementer session that something killed (exit 137) continues once in the same attempt, and it spends no repair (DI-21.690). Before, the run failed with `IMPLEMENTATION_FAILED`.

## [0.50.3] - 2026-12-26

It needs no drain mode and holds no migration.

### Fixed

- A reviewer or triage session that something killed (exit 137) gets one fresh session, and the run goes on (DI-21.689). Before, the run failed with `REVIEW_UNAVAILABLE`.
- The event of a killed agent session names the processes that the kernel killed out of memory and the memory peak of the sandbox.

## [0.50.2] - 2026-12-26

It needs no drain mode and holds no migration.

### Fixed

- A test check that expects the test name from its own command goes back to the validator before it runs (DI-21.688). `dotnet test` prints no name of a passed test, so passing tests counted as failed and spent a repair. `user-validator@17`.

## [0.50.1] - 2026-12-26

It needs no drain mode and holds no migration. It brings a new sandbox image, so each repository starts cold once.

### Fixed

- A container with a random published port starts also when a connection of the sandbox holds a port of the range that Docker used (DI-21.687). The fault failed tests that start containers, at random, and each failure spent a repair.
- When Sayso is down, the line of a missing early review says so. It named a version problem.

## [0.50.0] - 2026-12-25

It needs no drain mode. It holds one expand-only migration, which adds a column to `pull_request`. The new parts need Sayso 0.6.0. Sayso 0.5.0 works as before.

### Added

- Sayso gets the goal, the criteria, the requirements without a check and the constraints of the ticket with each early review (docs/specs/sayso-integration.md, DI-21.673). Factoree redacts and cuts them.
- The implementer can contest a Sayso finding that is wrong, with a reason and at least one path and line (DI-21.675, DI-21.676). Sayso decides. The proof pack lists each contested finding with the answer and the decision. `implementer/18`.
- The implementer gets the evidence detail, the test path and the challenge reason of each Sayso finding.
- The proof pack and the pull request say when Sayso found nothing that blocks, with the link and the cost.
- The product page shows the Sayso mode of each repository (DI-21.684).
- A stopped run cancels its early review in Sayso (DI-21.681).

### Fixed

- "Fixed in" goes only to a finding that Sayso closed as fixed (DI-21.677). Before, the reply hid an open finding from the next follow-up run.
- A request on a pull request whose checks are all Not proven gets the reply of a change that no check proves, and not "Done" (DI-21.679).
- The proof pack of a follow-up run no longer says that an open pull request is a draft (DI-21.685).
- The hold of an L4 pull request names a paused review, the label `sayso:skip` or a spent budget of Sayso, and how to release it (DI-21.678).
- A status or a mode of Sayso that Factoree does not know ends the wait at once and is named (DI-21.674). Before, the run waited 30 minutes.
- The line of a missing review says what Sayso waited for (DI-21.680).

## [0.49.4] - 2026-12-25

It needs no drain mode and holds no migration.

### Fixed

- A requirement about a border, a colour, a font, spacing or a size goes to "Needs your eye" and never to an automatic check (DI-21.671). Before, Factoree could check only that the button shows, and the proof pack said that its border holds.
- A ticket that asks only for a look gets one check that the page still shows the element, so its run goes on to a pull request (DI-21.672).

## [0.49.3] - 2026-12-25

It needs no drain mode and holds no migration.

### Fixed

- A request on a pull request that only a person can judge, such as "give the button a border", gets a reply that names the pushed commit and asks the person to look at it (DI-21.670). Before, the reply said "No change", though the commit held the change.
- The label of a step says "Check that the button "Hide ID" is visible" when the selector already holds the checked text.

## [0.49.2] - 2026-12-25

It needs no drain mode and holds no migration.

### Fixed

- The implementer and the reviewer get each requirement of the ticket that no check proves, such as "The button has a visible border" (docs/specs/requirements-without-a-check.md, DI-21.668, DI-21.669). Before, such a requirement reached only the proof pack, and nobody built it.
- The implementer gets the constraints of the ticket. Before, only the reviewer got them.

## [0.49.1] - 2026-12-25

It needs no drain mode and holds no migration.

### Fixed

- "Visual evidence" in the proof pack leads with a changed check that has a video, and counts only the checks that failed on the base commit (DI-21.665).
- The proof pack and the pull request link two equal screenshots of one check once (DI-21.666).
- A video shows no outline without its label (DI-21.667).
- The outline no longer covers the first letter of a text at the edge of the window.
- The label of a step says "the list" and not "the element ul".

## [0.49.0] - 2026-12-25

It needs no drain mode and holds no migration.

### Added

- The documentation site https://factoree-docs.pages.dev. It says what Factoree is, how it works stage by stage, and how to install, connect, run and repair it, with screenshots and diagrams. A coding agent reads the same pages as Markdown from `/llms.txt` (docs/specs/docs-site.md, DI-21.635 to DI-21.647).
- Each operation of the HTTP API has a summary and says who may call it.
- The proof pack shows the page before and after the change. The base run keeps its screenshots (docs/specs/clear-visual-evidence.md, DI-21.659 to DI-21.664).
- A QA finding opens with a verdict in one line, the expected and the actual result, numbered steps to reproduce it, and a video. Its Linear issue says the same.

### Changed

- A screenshot waits until the page is finished, scrolls to the element that the check looked at, and draws an outline around it.
- A video has 1280x720 pixels, starts with the page and not blank, and shows a pointer and a label for each step.
- "Visual evidence" in the proof pack shows one check. Every other screenshot and video is a link on the line of its check.
- `docs/operations.md`, `docs/agents-and-runs.md`, `docs/architecture.md`, `docs/context-sources.md` and `docs/repository-readiness.md` moved to the documentation site. README keeps the install and a link.

### Fixed

- The Install settings page no longer says that a change of the master key breaks every open link. Each link has its own token since 0.29.0.
- The table Repositories of a product wraps its buttons on a narrow screen, so no button is cut off.
- The message about a missing key of an error source names the place that takes the key: **Secrets** on the product page.

## [0.48.1] - 2026-12-25

Upgrade soon. This release holds a security repair for an install with two or more Linear workspaces. It needs no drain mode. The advisory with the details follows on GitHub.

### Added

- "Reconnect" on the Workspaces page gets a new Linear token for a workspace. Factoree checks every 15 minutes whether Linear accepts the token of each workspace, and the Workspaces, Products and Runs pages warn when it does not (#273, DI-21.652). Migration `20261231172200_linear_token_refused` adds one nullable column.
- "Add installation" on the Workspaces page binds a GitHub App installation that was made after setup.
- Install settings takes a new GitHub webhook secret.

### Changed

- Only an admin of the setup workspace opens the Temporal UI (DI-21.649).
- An administration call that names two Linear workspaces gets 400, and the key routes of the sign-in library are closed. Factoree's own API key page and routes do not change (DI-21.650).
- A person who leaves the Linear workspace loses access to Factoree within 15 minutes, also through an API key. A changed admin role applies in the same time (DI-21.658).
- A member with no admin role can revoke the member's own API key.

### Fixed

- The product page shows the nine default risk caps of a product, and a save no longer removes them (#274, DI-21.651). **Check each product that you saved before this release:** if Policy says "No risk caps." and you want them, add `security`, `authentication`, `authorization`, `payments`, `billing`, `cryptography`, `database-migration`, `infrastructure` and `secrets` with L2.
- Error watch and QA sweeps start their check sandboxes only on the sandbox providers that the product allows (DI-21.648).
- A setup that starts after a change of the product allow list runs, and no longer ends as "no change" (DI-21.655).
- Two sandbox providers with one priority and no limit share the runs (DI-21.656).
- `PUT /admin/github-installations` reads the repositories of the installation at once, so a known repository leaves a removed installation.
- A Linear delivery with an old timestamp no longer shows as a webhook secret mismatch.
- The pull request body keeps `<n>` in a criterion (DI-21.657).
- Error messages and hints name the page that repairs the fault: a runner is chosen on the product page, not in `.factoree/config.yaml`.

## [0.48.0] - 2026-12-24

### Added

- Benchmarks. An operator compares 2 to 4 implementer models on past runs of a product. Each model writes the change of a past run again from the original commit and the frozen contracts, and the checks that the past run passed judge it. A trial posts nothing to Linear and pushes nothing (docs/specs/benchmark.md, DI-21.625 to DI-21.634). Migration `20261231172100_benchmark` adds four tables and three nullable columns.
- The page "Benchmarks". It checks which past runs still have their original input, and names the reason for each refused one. It shows the estimated cost before the start and needs a cost cap. The result is a matrix of past runs and models with the passed trials, repairs, cost and time.
- The factory floor shows a running benchmark at the intake of its line. The Runs list, the results and the retros leave trials out.

## [0.47.0] - 2026-12-24

### Added

- QA sweeps. On a schedule or with "Run now", agents use the running product and look for defects. A mapper lists the areas of each repository, and an explorer uses one area at a time without its source code. Factoree repeats each finding 3 times in new sandboxes, and a refuter reads the code and tries to disprove it. When the app breaks each time and the refuter agrees, Factoree creates one Linear issue and delegates it. Sweeps are off by default (docs/specs/qa-sweep.md, DI-21.617 to DI-21.624, #127). Migration `20261231172000_qa_sweep` adds the tables.
- The page "QA", with each sweep, its cost, the areas, and each finding with its runs, screenshot and refuter verdict. A person creates the issue of a finding that Factoree does not send itself, or dismisses it with a reason.
- The section "QA sweeps" on the product page: schedule, cost cap, daily issue cap and repositories.
- The agent roles "Mapper", "Explorer" and "Refuter" in the agent settings and in the cost of a product. The factory floor shows each explorer at the intake of its line.
- The browser steps `press` and `select` in a validation plan.

### Changed

- The fix of a QA finding or of a reproduced production error runs the exact check that failed before it. A validator can no longer replace it (DI-21.615). Migration `20261231171900_frozen_check` adds one column.
- The browser driver records page errors and responses of 500 or more. Only the check of a fault fails on them (DI-21.616).
- The first QA sweep of a product adds the risk cap `qa-sweep: L3`.

### Security

- An explorer cannot open the source code in its sandbox, and no session of a sweep holds a product secret except its runner credential (DI-21.618).

## [0.46.0] - 2026-12-23

### Added

- Error watch. A product can have error sources: New Relic, Sentry or Datadog, each with a read-only key. Every 15 minutes Factoree reads the production errors, chooses the new, returning, spiking and frequent ones, and finds the repository of each. An investigator reads the code at the deployed commit and names the root cause. Factoree checks each cited line, runs the proposed reproduction itself, and creates one Linear issue per error. It delegates the issue only when it reproduced the error (docs/specs/error-watch.md, DI-21.601 to DI-21.614). Migration `20261231171800_error_watch` adds four tables and seven columns. In New Relic, it reads the errors of the APM and browser agents, and not the errors of an OpenTelemetry service (DI-21.604).
- After the production deploy of a fix, Factoree compares the events of the 24 hours before and after it, and comments on the issue. An error that continues starts one follow-up run.
- The page "Errors", with each chosen error, its state, cost, issue and result after the deploy. A person can choose a repository, create the issue of an inconclusive error, or dismiss an error there.
- The section "Error sources" on the product page, with a connection test, service rules, an optional alert URL, and the limits per day.
- The agent role "Investigator" in the agent settings and in the cost of a product. The factory floor shows an investigator at the intake of its line.

### Changed

- The retro proposes no error finding for a product with an error source.
- The first error source of a product adds the risk cap `production-error: L3`.

### Security

- An investigator session holds no product secret except its runner credential, and it reaches the host of its model only (DI-21.603). A run reads the issue of a production error without the text that came from the tool (DI-21.601).

## [0.45.1] - 2026-12-23

### Added

- Request headers on a signal source, up to 10, in place of one bearer token. A value names a product secret as `{secret:NAME}`, so a New Relic, Sentry or Datadog key can work without OAuth. An existing source shows its bearer secret as an `Authorization` header and needs no edit. Migration `20261231171700_signal_source_headers` adds one column (docs/specs/signal-source-headers.md, DI-21.597 to DI-21.599, #217).
- `{until}`, `{since_epoch_s}`, `{since_epoch_ms}`, `{until_epoch_s}` and `{until_epoch_ms}` in the arguments of a signal query. The connection test shows the arguments that each query sent (DI-21.600, #218).

### Changed

- The admin API of a signal source takes `headers` and refuses `secretName` with a 400 (DI-21.598).

### Security

- A signal source with a header other than `Authorization` follows no redirect, so its key reaches no other host (DI-21.599).

## [0.45.0] - 2026-12-23

### Added

- Kept transcripts on the run page. The page lists each kept agent session with its role, attempt, size and time, and opens it as a timeline of messages, tool calls with their input, tool results, and the recorded time of each tool call. A run with no transcript says why and names "Keep transcripts" (docs/specs/read-transcripts.md, DI-21.590 to DI-21.596, #241). Migration `20261231171600_run_transcript_numbers` adds one column to `Run`.
- `GET /admin/runs/:id/transcripts` and `GET /admin/runs/:id/transcripts/:role/:attempt`, with `format=text` for the whole redacted text.
- A progress line in Linear every 15 minutes while an agent session works, with the role, the time and what the session does now. Linear no longer marks a long session as stopped (docs/specs/session-progress.md, DI-21.571, #242).
- Host credential health. Factoree tests each header credential and registry login of each product every 6 hours. A refused one shows at the top of the product page, in its Host credentials list and in the new section "Host credential health" of Install settings. It clears when a later test or a new secret succeeds. Migration `20261231171500_host_credential_health` adds 4 nullable columns to `host_credential` (docs/specs/host-credential-health.md, DI-21.584 to DI-21.589, GitHub issue 238).
- `GET /admin/install/host-credential-health`, and `test` on each entry of the host credential list.

### Changed

- A header credential is tested on save with one GET to its host. A 401 refuses the save. Any other answer and a network fault do not. With no path prefix, a 401 refuses the save on `npm.pkg.github.com` only.
- A host credential that a save does not change no longer blocks the save when its host refuses it (DI-21.587).

### Security

- Factoree removes HTML comments and invisible characters from the title, the description, the comments, the replies and the linked issues of a ticket before an agent reads them. The context post in Linear shows what it removed, and the proof pack names the counts (docs/specs/hidden-ticket-text.md, DI-21.572 to DI-21.575).

### Fixed

- The tokens and the turns of a Claude Code session are the totals of the session. When background work ended after the final turn, Factoree showed those of the last turn only (DI-21.570, #240).
- A run or a setup whose log shows that a host refused a host credential no longer ends as an invalid Run configuration. It ends with `HOST_CREDENTIAL_REFUSED`, names the host and asks for a new secret on the product page. It starts no recovery run and no setup run (DI-21.580 to DI-21.583).
- The redactor also removes the JSON-escaped form of a secret, so a secret with a quote, a backslash or a line break no longer stays in a kept transcript (DI-21.594).
- Two kept transcripts of one role in one run no longer take the same number, and the retro export no longer drops one of them (DI-21.591).
- The redactor reads a long word without a break in linear time. 100,000 letters took it many seconds (DI-21.592).

## [0.44.1] - 2026-12-23

### Fixed

- The original tests run takes the verify commands before `test` too, so a `test` command that needs the output of `build` no longer marks a harmless change. A command before `test` that fails with the original test files marks the change. With `verify.testReport`, these commands run again before the comparison, so an old build cannot hide a test that is gone (docs/specs/check-file-policy.md, DI-21.569).

## [0.44.0] - 2026-12-23

### Added

- The early Sayso review. With a Sayso connection in Install settings, Factoree sends each verified patch to Sayso before the pull request opens, beside its own reviewer. A blocker or a confirmed major starts a repair, which it shares with failed user validation and reviewer blockers. When the repair budget ends, an open blocker fails the run, and an open major is published, listed first under "Needs your attention", and holds L4. An open major is published the same way when the run has no time for another attempt. A failed run keeps its Sayso findings: a Sayso blocker refuses the draft, and the follow-up run reads it. With no verdict after 30 minutes or on a Sayso error, the run publishes, and the proof pack and a run event say that the review is missing. It needs Sayso 0.5.0 or later. The product switch "Early Sayso review" is on by default (docs/specs/sayso-early-review.md, DI-21.530 to DI-21.543). Migration `20261231171300_sayso_early_review`.
- "Test connection" for Sayso in Install settings, which shows the Sayso version.
- The product setting "Changes to checks", for a change to a file that defines a check and for a change that weakens a test. `hold`, the default, opens the pull request ready for review, lists the files first and keeps auto-merge off. `draft` opens a draft, as before. `allow` only lists the files. `.factoree/config.yaml` cannot set it, and each change of it writes a policy history row (docs/specs/check-file-policy.md, DI-21.495 to DI-21.508).
- The original tests run. When a change edits or deletes an existing test file, Factoree runs the original files against the new code in the reviewer's check sprite. A failure, a timeout, a deleted test file or a missing test marks the change, and the policy applies. The proof pack names the files and shows the output.
- `verify.testReport` in `.factoree/config.yaml` names the test report of the repository, in JUnit XML, TRX or `go test -json`. The original tests run reads it to find a test that no longer runs (DI-21.494).
- The state check and the auto-merge reason name the files that hold an L4 merge back.
- The recovery run. A run that ends on `INTERNAL_ERROR`, `PROVIDER_UNREACHABLE`, `REFINEMENT_UNAVAILABLE`, `REVIEW_UNAVAILABLE`, `VALIDATION_BLOCKED` or `PUBLICATION_FAILED` with no pull request starts one new run of the same work item by itself, 10 minutes later when the model provider was unreachable. Its cost cap is what the failed run left. Linear gets one line, and asks for a reply only when the recovery run fails too. A stop or a reply cancels one that did not start. A cause that a new run meets again, such as a ticket over the criteria limit or a rule of the branch that refuses the push, starts none. The run page links both runs, and the Results page counts recovery runs and those that succeeded (docs/specs/unattended-runs.md, DI-21.510 to DI-21.514, DI-21.517, DI-21.522).
- The L4 gate waits for every check run and commit status of the head, and holds on a failed one unless it also failed on the base. A head with no check waits 10 minutes when the base has one. The state check names the check (DI-21.518, DI-21.520, DI-21.521).
- Test reviews. A background workflow measures the tests of one repository 3 times, asks a fresh agent for speed-ups and removals as patches, and checks each one by running it. A speed-up stands when 3 runs pass, the same tests run and the median falls by at least 10%. A removal also needs 20 small faults in the covered code that the other tests catch, and unchanged line coverage. "Start test review" on a repository starts one, and the product switch "Automatic test reviews" (off by default) lets a retro start one for a repository whose `test` command has a median over 5 minutes. A review never holds a sandbox slot that a waiting run needs. The Retro page lists the reviews with the slowest tests, the time no test explains, and each proposal with its numbers or its reason. "Create issue" delegates the change with the patch as reference. In the run of a removal, the check file policy of the product decides on every edited or deleted test file (docs/specs/test-review.md, DI-21.550 to DI-21.568). Migration `20261231171400_test_review`.
- The setup run proposes and proves `verify.testReport`, a JUnit XML, TRX or `go test -json` report. Prompt `setup@23`.
- The retro export holds the time of each verify command. Prompt `retro@4`.

### Changed

- With a Sayso connection, L4 waits for a finished Sayso review of the head from the moment the pull request opens, and reads the verdict, the severities and the override from the Sayso API. A Sayso finding that is not a blocker or a confirmed major starts no PR follow-up run (DI-21.536, DI-21.538).
- After a review app event, the PR workflow plans as soon as each review app completed its check on the head. The 2 minute quiet window stays for an app with no check, for a failed or pending CI check and for a human decision (DI-21.537).
- **Every existing product takes `hold`.** A change to a file that defines a check no longer opens a draft. Select `draft` on the product page to keep the draft.
- Prompt `reviewer@10` lists each edited or deleted test file, and the pull request body says which criterion each edit serves. Migration `20261231171100_check_file_policy` adds `Product.check_file_policy`, `pull_request.check_files` and `pull_request.check_files_head_sha`.
- "Changes to checks" is in Preview until its live lines pass.
- A wait for a human answer no longer uses the run limit. One wait lasts at most 24 hours, and a run whose sandbox ended during it continues in a new one (DI-21.515, DI-21.516).
- The L4 gate reads the repository settings again at each pull request event and at the 6 hour re-read, so "Allow auto-merge" takes effect on an open pull request (DI-21.519).

### Fixed

- E2B no longer pauses a sandbox while a command runs longer than 10 minutes (DI-21.563).
- A coverage report or a test report larger than 8 MiB no longer fails the setup proof, the coverage of added lines and the original tests run on Kiln (DI-21.564).

## [0.43.0] - 2026-12-19

### Added

- The OpenSpec design record. A Factoree OpenSpec change holds a `design.md` when the run decided something beyond the proposal, rendered from data frozen with the validation contract under the `spec-driven` sections: Context (the repository's own contracts, ADRs and specs), Goals / Non-Goals, Decisions and Risks / Trade-offs. A PR follow-up run merges it per section. The Factoree schema gains an optional `design` artifact, so a repository on the 0.42.0 schema reads OpenSpec only until its next setup run proposes the new schema (docs/specs/openspec-design-record.md, DI-21.493).

## [0.42.0] - 2026-12-18

### Added

- OpenSpec. A repository with `openspec/` gives its specs to the refiner: `openspec/specs/**/spec.md` freezes as `architecture_documentation`, and archived and open changes as `documentation`. With the Factoree schema (`openspec/schemas/factoree/`), the refiner proposes spec deltas as data, a gate counts the ASD-STE100 writing limits and checks each scenario against a frozen criterion, and the change freezes and hashes with the validation contract. Each capture renders and archives the change into the patch, refuses an implementer edit of `openspec/`, and the check sprite validates each spec it wrote. A PR follow-up run merges into the one change of its pull request. "Use OpenSpec" on a repository row starts a setup that adds the schema. The proof pack lists each scenario with its criterion. The sandbox image pins the OpenSpec CLI 2.4.1 with telemetry off. Prompts `refiner@20`, `implementer/16`, `setup@22` (docs/specs/openspec.md, DI-21.490 to DI-21.492).

## [0.41.0] - 2026-12-18

### Added

- `bootstrap.systemPackages`, the Debian packages a repository needs beside its mise toolchains. Factoree installs them as root through a root-owned helper of the sandbox image, in one step right after the checkout of the base and before the patch or any repository command, and that step seals the sandbox, so no repository command and no agent can install a package. `deb.debian.org` is open only during that step. The setup session and the retro sandboxes seal before their agent. Fly Sprites and the local adapter fail a list with a reason. The setup prompt is `setup@21` (docs/specs/system-packages.md, DI-21.480 to DI-21.483).
- Git submodules. Every checkout initializes the submodules of `.gitmodules` at the commits the index names, over HTTPS only, with a same-host SSH URL rewritten to the HTTPS origin and each submodule push URL disabled. A patch that adds or bumps a submodule reproduces in the check sprite and at publication, also from a warm snapshot. `.gitmodules` joins the warm snapshot key, the setup derived hosts name its hosts, and the read token of a checkout covers the product's accepted repositories of the same GitHub App installation. A patch that points a submodule at a commit its remote does not hold fails with the reason (DI-21.484 to DI-21.487).

### Fixed

- A setup pull request that closes without a merge now reads "pull request closed" on the product page, and its link goes. The reconcile reads every open setup of a repository, so an older setup that merged ends merged. A setup pull request close starts the reconcile, so it no longer waits for a push (GitHub issues 198 and 215, DI-21.488).
- "Run setup again" no longer leaves a second setup pull request open: the new one closes the older one with a link to it and deletes its branch (GitHub issue 211, DI-21.489).

### Changed

- The repository badge "active" reads "configured", and an open setup pull request shows in blue, so the two no longer share one green (GitHub issue 216).

## [0.40.1] - 2026-12-18

### Fixed

- The triage sandbox of a PR follow-up run, the check sandbox of a bring-current run and the delivery of the context files send heartbeats. Before, a sandbox that took longer than 2 minutes to build failed the run with `activity Heartbeat timeout` on each retry (GitHub issue 225).
- The publication steps send heartbeats. Before, a publication that took longer than 2 minutes failed with the same heartbeat timeout.
- A workflow proxy with a heartbeat timeout now accepts only the activities that send heartbeats, so the typecheck refuses the next gap.

## [0.40.0] - 2026-12-17

### Added

- The `commits` key of `.factoree/config.yaml` sets the format of Factoree's pull request titles and commit subjects: a `subject` template with `{type}`, `{scope}`, `{title}` and `{key}`, a `types` rename map, `maxLength` and a `scopes` path map. A repository without it keeps the work item title and the Linear key. Conventional commits, release-please, semantic-release, gitmoji and key prefixes work (docs/specs/commit-format.md, DI-21.474 to DI-21.478).
- The refiner freezes the change type as a determined proposal: the label Bug gives `fix`, Feature gives `feat`, otherwise a cited ticket sentence. With neither, the type is `chore`, and the run decision says so. The run page lists the decision.
- The reviewer cites each breaking change of a public interface. Factoree then adds `!` to the subject and a `BREAKING CHANGE:` paragraph to the commit.
- The setup agent writes `commits` from commitlint, release-please and semantic-release config files and the recent commit history. The setup report shows the template and its source.

### Changed

- Setup commits, skill proposal commits and bring-current merge commits take `chore` when the template names `{type}`. A follow-up commit keeps the type of its pull request, or takes `chore` when the repository allows no squash merge.
- Prompts `refiner@19`, `reviewer@9` and `setup@20`. Migration `20261231170900_run_commit_type` adds `Run.commit_type`.
- Commit format is in Preview until its live lines pass.

## [0.39.0] - 2026-12-09

### Added

- `FACTOREE_SANDBOX_URL`, the base URL at which a sandbox reaches the API. The context gateway and the retro gateway use it, and the sandbox egress allows its host. It defaults to `FACTOREE_PUBLIC_URL`. Every link for a human keeps the public URL. An install whose public URL is private sets it to a public host that serves only `/context-gateway/mcp` and `/retro-gateway/mcp`. The Helm chart gets `sandboxURL`, and Install settings show the URL in the Sandbox providers section (docs/specs/sandbox-url.md, DI-21.473, issue 208).
- Before a refiner or retro session with a gateway, the worker checks from the sandbox that the gateway answers. When it does not, the session runs without the gateway. A run records a `context_gateway_unreachable` event, the run page Context search section shows "Gateway unreachable", and the keyword suggestions of the context sources freeze as in 0.37.0. A retro records a `gateway_unreachable` fault.

### Changed

- Every feature leaves Preview. The live matrix records an operator sign-off from a client install on 0.38.0 for each open line, so no page shows the Preview badge.

## [0.38.0] - 2026-12-09

### Added

- Refiner context search. The refiner gets the context gateway, a Factoree MCP server served by the API, with `search_context` and `read_context` over the product's MCP, Backstage, llms.txt and GitHub repository sources. The issue no longer has to name a guideline, a standard or an API contract: the refiner searches for the subjects the change touches and reads what applies. MCP searches through the server's discover tool, so Assay's `factoree_discover` searches by meaning. A GitHub repository is searched with `git grep` at the pinned SHA. llms.txt matches the link titles. Backstage uses the catalog full-text filter. Each session has 20 searches, 30 reads and 256 KiB per result, and the gateway opens only a ref that a search or a suggestion returned (docs/specs/refiner-context-search.md, DI-21.468 to DI-21.472).
- The refiner proposal gets a `context` list of the documents the implementer needs, each with a reason. Factoree freezes a listed document only when the gateway recorded a read of it in the run and its content still hashes to that read. It writes the document to the work sprite as a context file. A ref with no recorded read is dropped, with a `context_selection_dropped` run event. The refiner prompt is `refiner@18`.
- The run page gets a **Context search** section, which lists each suggestion, search, read and refusal and marks the reads that reach the implementer. `GET /admin/runs/:id/context-search` serves it.
- Migration `20261231170800_refiner_context_search` adds `context_gateway_session` and `context_gateway_call`, expand only.

### Changed

- The upfront keyword hits of the MCP, Backstage, llms.txt and GitHub repository sources become context suggestions in the refiner prompt. They no longer freeze by themselves. Followed issue links and repository context (ADRs and authority files) still freeze up front. A Backstage suggestion still pins the repository it names when the repository asks for automatic discovery.
- The work sprite reaches the host of `FACTOREE_PUBLIC_URL` when the product has a searchable context source.

## [0.37.0] - 2026-12-08

### Added

- GitHub repository context source (#199). A product can add a second GitHub repository, such as a private docs or framework repository, as a context source. Factoree reads it through the GitHub App with a read-only token, and accepts it only when the App installation belongs to the same workspace. No product secret is needed. Each file gets its class as in a reference repository: accepted ADRs, contracts, and Markdown files that the source's or the repository's own authority globs name as architecture documentation. Superseded and rejected ADRs drop out, and source code is never offered. A run keeps at most `maxPages` files whose path or front-matter title names its topics, and the work sprite gets them as context files. A save and **Test** refuse a repository the App cannot read (docs/specs/github-repository-context-source.md, DI-21.464 to DI-21.467).

## [0.36.1] - 2026-12-08

### Changed

- 15 features leave Preview: agent session usage and hangs, autonomy levels, E2B sandbox provider, early review sprite, Kiln sandbox provider, model picker, PR body for humans, PR feedback loop, Proof Pack and visual evidence, refiner agent, repository setup and services, run diagnostics, run failure detail, run recovery and run speed. `docs/build/live-matrix.md` marks each of their rows `passed`. It also marks pr-review-merge-and-deploy line 10 `passed` from GitHub issue 197; that feature stays in Preview. A row cites a run of GitHub issue 197 or of the factoree.tennant.dev install where one shows the line, and the operator's attestation on 0.35.0 where none does.

## [0.36.0] - 2026-12-05

### Added

- PR comments (#119). Each human decision on a Factoree pull request gets one answer on GitHub at the end of the run that took it: "Done in <sha12>", the answer, "No change: <reason>" or "Run failed: <diagnosis>". A line comment gets it in its thread, and the other decisions share one comment. Factoree removes its 👀 and adds 🚀 for done and answered, or 😕 for no change and failed. Each reply passes the redactor, drops the `@` of each mention it quotes, and carries a hidden marker, so a retry or a redelivery posts nothing twice (docs/specs/pr-comments.md, DI-21.452 to DI-21.463).
- Factoree reads each comment and its review again when it takes them. A deleted comment starts nothing, an edited one counts with its new text, and an edit that adds the mention starts a run. A submitted review whose body or any line comment mentions Factoree takes every line comment of that review. A line comment of a pending review waits for the submit.
- The prompt of a line comment holds the earlier comments of its thread, the diff hunk of an outdated comment, and each `suggestion` block to apply. A review app finding that a decision names by label carries its whole thread, at most 10 comments.
- A push to the branch by anyone other than Factoree during a PR follow-up run, before the run pushed, stops the run as "the branch moved". One new run takes the new head and every open decision after settle.
- A decision is done only when the run pushed a verified commit and a frozen criterion cites it. The refiner tags each criterion with the decisions it comes from (`refiner@17`), and the frozen contract keeps the tags. A decision whose criteria all dropped, or that no criterion cites, gets "No change" with the reason. Migration `20261231170700_validation_assertion_decisions` adds `ValidationAssertion.decisions`, expand only.
- In a change set, one set run takes the open decisions of every open member, and each decision gets its reply and reaction on its own pull request.
- A mention on a merged or closed pull request from a user with write access gets a one-line reply and 😕. `docs/quickstart.md` lists the `Issue comment`, `Pull request review comment` and `Pull request review thread` events and Actions read.

## [0.35.0] - 2026-12-03

### Added

- Self retro (#128). An install-level retro whose subject is Factoree. On a schedule or with "Run now", one agent session reads the ended runs of each workspace that shares its runs, and the source archive that the image now ships for its build commit. It proposes self findings: a `defect`, a `behaviour` or a `diet`, each with a failure class from a fixed list, cited runs, cited `path:line` at the running commit, a prediction and a fingerprint. Factoree drops a finding whose run or line does not exist, or that predicts no number. The page is under Install settings and needs an install admin. It shows the runs read, the cost, the findings, "Predictions held: N of M", and the human touches per run, first-pass rate, repairs, hung sessions and cost per run, per release and per prompt version (DI-21.430 to DI-21.450).
- Each workspace has "Share runs with the self retro" on its Retro page, off by default. A workspace with the switch off has no run in the self retro.
- Install settings hold the self retro schedule, runner, model, effort, cost cap and its own runner credential. `FACTOREE_SELF_RETRO_CREDENTIAL` and `FACTOREE_SELF_RETRO_CREDENTIAL_NAME` win over the stored credential.
- "Report to Factoree" on every install, and "Allow reports to the Factoree upstream" in the self retro settings, on by default. The dialog shows the report with each `[removed]` highlighted and lets the admin edit it. "Open on GitHub" opens the issue form `.github/ISSUE_TEMPLATE/self-retro-report.yml` of the upstream repository in the admin's browser. Factoree calls no GitHub API.
- "Create issue" on an install with a Factoree product: a Linear issue labelled `self-improvement` in that product's team, delegated unless a cited path is in the protected core (`src/domain/self-retro/protected-paths.ts`). The label caps a run at L2 in every product, and `PUT /admin/products/:id` answers 422 to a higher cap for it. A self pull request that changes a protected path ends `PUBLICATION_FAILED`. Its body shows the prediction and the diff of each changed prompt. The reviewer prompt `reviewer@8` vetoes a weakened check or gate and a prompt change with no version bump on such a work item.
- `GET /version` returns `upstreamRepository` and `modifiedBuild`. Migration `20261231170600_self_retro` adds the self retro tables and columns, expand only.
- PR live state (#175). Each Factoree pull request has one `Factoree` check run on its head. It shows what Factoree does now and what comes next: `queued` while the reviews settle, with the pending review apps and the latest end; `in_progress` during a PR follow-up run or a bring-current run, with the start post and links to the run page and the agent session; `completed` with "Pushed <sha>", "No commit: …", a handover to a human, or the next event Factoree acts on. Its conclusion is `success` or `neutral`, never `failure`, and a new head supersedes the check run of the old one. Each commit that Factoree pushes ends with git trailers: `Factoree-Cause` per review app finding, CI check, human decision or base update that it answers, and `Factoree-Run` with the run page. The GitHub App asks for Checks write: an installation that has not accepted it gets no check run, the run records a `state_check_refused` event, and the install settings page and the setup page name the permission to accept (docs/specs/pr-live-state.md, DI-21.403 to DI-21.408).

### Fixed

- The first retro of a tenant reads only the runs of the last 7 days, as its signals do (#182). It read up to 200 runs back to the start of the install before (DI-21.411).
- Each new run records the Factoree release and commit that it runs on (#182). The retro reads them, and the retro prompt `retro@3` tells the agent that a fault seen only on an older release may be fixed. Each factory finding names the release range of its cited runs, and the Retro page shows that range on the finding. A run from before this release shows as "before 0.35.0", and a run of a build with no release number as "unknown build" (DI-21.410, DI-21.412). Migration `20261231170500_run_factoree_version` adds two nullable columns.
- A factory finding proposes only a change in the product's repositories or product settings, and names which (#181). It no longer proposes a change to Factoree's own code, which "Create issue" would delegate to a run that cannot make it. A Factoree-side cause appears in the evidence as "Factoree side: ..." (DI-21.413).

## [0.34.1] - 2026-12-03

### Fixed

- The retro detail page shows again (#179). `GET /admin/retros/:id` now returns `webResults`, which the page reads for every retro.
- Registry mappings match a URL written without the closing `/` (#178). The mapping of `https://npm.acme.internal/` now maps `registry=https://npm.acme.internal`, and the capture maps it back. A mapping still never matches a longer host such as `https://npm.acme.internal-mirror.example` (DI-21.401).
- Two new refusals can fail a setup or a run as `CONFIGURATION_INVALID` after the upgrade (#178, DI-21.401). Factoree refuses a URL prefix that holds a quote, `<`, `>`, `#`, `,` or `}`, also in a list that an earlier release saved. Edit such a mapping on the product page. Factoree also refuses a mapping when a tracked text file at the base holds its target without the closing `/` before the end of a URL, such as `"https://mirror.example/npm"`. Choose another target prefix.
- A mapping now covers a derived host entry with more than 20 URLs when it covers each URL (#178). The setup report and the repository picker no longer list such an entry, and the setup reachability check no longer probes it (DI-21.402).

## [0.34.0] - 2026-12-03

### Added

- Live matrix (#133). `docs/build/live-matrix.md` lists each "How I know it works" line of each spec that needs a real service, with its state, its mode and its evidence. `checks/live-matrix.sh` fails `npm run lint` when a spec has no section, or when a spec changed after a pass of one of its rows. `just live <scenario>` runs one of seven scenarios against the install at `LIVE_FACTOREE_URL`: `drain-upgrade`, `first-run`, `setup-fresh`, `pr-follow-up`, `bring-current`, `change-set` and `l4-merge-deploy`. `just live` runs all of them in that order. A scenario acts through Linear and GitHub, asserts from the administration API with `LIVE_FACTOREE_API_KEY`, and prints its matrix rows. A row reads `passed` only on a tagged release or release candidate. A missing key or fixture exits 78 with `BLOCKED_EXTERNAL` before any side effect. `docs/live-acceptance.md` lists the fixtures.
- Preview features. `npm run gen` writes each feature with a live row that has not passed to `ui/src/generated/preview-features.json` and to the "Preview features" list of the README. The UI shows "Preview" on the page or the setting of each such feature.

### Changed

- The live check no longer reads `FACTOREE_DATABASE_URL`, `FACTOREE_TEMPORAL_*` or `LIVE_GITHUB_REPOSITORY`. It reads the sandbox provider from the administration API. `just live-local` and `just live-sprite` run the `first-run` scenario, and their pass fills no row.

## [0.33.0] - 2026-12-03

### Added

- Registry mappings (#126). A product lists private package sources that the sandbox cannot reach, each pointed to a target that it can reach: a URL prefix to a URL prefix, or a Go module path to a GOPROXY URL. Every sandbox applies them after its checkout and before its bootstrap, and each patch capture maps them back, so the repository and the pull request keep the private sources. A mapping whose target the repository already holds fails the setup and names the file. The setup report lists each mapping and the count of files it rewrote, and a mapping change makes the next setup run again (docs/specs/registry-mapping.md, DI-21.381 to DI-21.393).

## [0.32.0] - 2026-12-02

### Added

- Linear first (#135). The README, the quickstart and the first step of /setup, Requirements, state that Factoree needs a Linear workspace and a GitHub organisation or user account, and that it supports no other work source. A new install opens setup on the Requirements step. Sign-in stays Linear only. `npm run lint` runs `checks/linear-names.sh`: it fails when `src/domain`, `src/workflows` or `src/activities` holds a Linear-named word that is not in `checks/linear-names.allow`, and when that file lists a word the source no longer holds (docs/specs/linear-first.md, DI-21.380).

## [0.31.2] - 2026-12-02

### Fixed

- Floor replay keeps every part of the floor in sync at the selected speed. One floor clock moves the crates, the belts, the crew, the props, the retro consultant, the labels, the clock text and the scrubber, per animation frame and not in 250 ms steps. A crate walks between two stations at the replay speed, pause stops everything, and a seek, a timeline mark, previous and next, and a jump over quiet time put each crate where that moment puts it. Looping motion such as the belt stripes runs at the replay speed up to 10x, so it does not flicker at 60x and 120x. Live time follows the wall clock after the computer sleeps, does not shake with the latency of each poll, and runs while the models load (DI-21.373 to DI-21.378).

## [0.31.1] - 2026-12-02

### Fixed

- A finding that a human decision references is triaged before the refiner, not after it. The refiner reads each verdict under the decision that references the finding, so a question about a kept finding can get its criterion in the frozen contract, and "ignore S-2" gets none. The verdict on a finding that a change request references is discarded, with no reply and no proof-pack count. An L0 run skips this triage, and a fault of it records a `triage_skipped` run event and the run goes on. An open run from 0.31.0 keeps the triage after the refiner (DI-21.363, DI-21.370, DI-21.372).
- An agent session row no longer stays `running` after a worker shutdown. The heartbeat keeps the processes an attempt cancelled for an earlier attempt, so the next attempt ends their rows and never takes one of them over. A stop, or a provider that cannot reattach, ends those rows too (DI-21.362, DI-21.364, DI-21.371).
- `GET /admin/results` and `GET /admin/pull-requests` answer 403 to a caller who is no member of the workspace, as every other admin route does. A product of another workspace still gives 404 (DI-21.361).
- `tests/workflow/pr.workflow.test.ts` no longer breaks the time skipping of its shared test environment. Each test waits until the workflow has no task and no activity in flight before it terminates the workflow, and a check after each test fails when one day of test time takes more than 5 seconds.

## [0.31.0] - 2026-12-02

### Added

- Results page (#136). Results, beside Runs, shows what the factory delivered over the last 7, 30 or 90 days, for all products or one: work items delegated, runs by end state, pull requests opened, merged and closed unmerged, the merge rate, delegation to pull request (median, p90, and factory, human, slot and blocker time apart), pull request open to merge, first-pass rate, repairs per run, failed runs by category, PR follow-up runs, failed-deploy share, cost per run, cost per merged pull request, the cost of work that did not merge, and human touches. Each number has weekly buckets in UTC, and each number and each week opens the runs or pull requests behind it. A rate over fewer than 5 items shows its count and no rate. A session with no cost is named, not read as zero. `GET /admin/results` returns the same numbers, and is in the OpenAPI document (docs/specs/results-page.md, DI-21.347 to DI-21.360).
- The Runs list takes `metric`, `from`, `to` and `failureCategory`, and a new Pull requests list (`GET /admin/pull-requests`) takes `metric`, `from`, `to` and `productId`. Each list returns the count of its rows.

## [0.30.0] - 2026-12-01

### Added

- Proof without a page (#139). After the last attempt passes, Factoree runs the same checks once more in a base sprite: the base commit with the new test files and no other change, with its services, seed, preview and accounts. The refiner predicts before any code exists whether each check fails or passes there, and the proof pack labels each check `Proven`, `Holds`, `Not proven` or `Base did not run`, with both sides, such as "500 on base, 200 on the change". A Not proven check gets one more validator round, comes first under "Needs your attention", and keeps the pull request a draft; an L4 run does not merge it. The product setting "Base run" turns it off. A contract from before this release shows the base outcomes with no label, and a change set gets no base run (GitHub issue 139, docs/specs/proof-without-a-page.md, DI-21.330 to DI-21.346).
- A command check can match its output with `expectOutputContains`, poll, and run up to 4 setup commands. A command that prints an error and exits 0 no longer passes.
- `probes` in `.factoree/config.yaml` name read-only commands that read a service's state. A `probe` plan entry triggers, waits and observes on one mechanism. The setup run writes and proves a probe for each database, cache or broker in the compose file.
- `verify.coverage` runs once after publication, in the check sprite of the last passed attempt, and shows "Coverage of added lines: N of M" in the proof pack. Factoree reads lcov, Cobertura, Go coverprofile and JaCoCo. The setup run proposes and proves the command, and writes a `build` command that compiles the tests.

## [0.29.0] - 2026-12-01

### Added

- `factoree rotate-key` changes the master key. It reads the new key from `FACTOREE_MASTER_KEY` and the old key from `FACTOREE_MASTER_KEY_PREVIOUS`, re-encrypts every cipher column in one transaction, and prints a count per table and column, never a value. A second run changes nothing. While `FACTOREE_MASTER_KEY_PREVIOUS` is set, the API and the worker read with both keys, so the pods roll with no failed read. New cipher text names its key id, and a read that no key opens names the row's key id and each configured key id. The rotation ends browser sessions; API keys keep working (GitHub issue 134, docs/specs/operations-and-key-rotation.md, DI-21.321 to DI-21.329).
- Screenshot and video open links no longer depend on the master key. Each stored artifact has its own open token, and `rotate-key` fills the token of each older artifact from the link already posted, so every link in Linear and on pull requests keeps working after a rotation.
- `docs/operations.md` states what to back up, how to restore, how to rotate the key and what to size, with the result of a local restore drill. The README links it, and `checks/readme-version.sh` keeps its version pin current.

## [0.28.1] - 2026-12-01

### Fixed

- A human decision that names a review app finding, such as `@factoree fix S-1`, now gets that finding. Factoree reads the label at the start of the first comment of each review app thread on the pull request, open, answered or resolved, and puts the full finding under the decision that names it. The decision's words say what to do with it. A finding that a change request names skips triage, and its thread gets "Handled in <sha> as <author> decided in <place>."; a finding that only a question names goes to triage as before. A reference with the prefix of a label on the pull request that matches no finding gives "Factoree found no finding S-7 on this pull request." Kept-finding lines keep the label, as `(sayso S-1, path:line)` (GitHub issue 157, DI-21.311 to DI-21.320).

## [0.28.0] - 2026-12-01

### Added

- Factoree refuses to publish a patch that adds a secret. The worker scans each captured patch, and the exact bytes of each push, for every secret value it holds for the run and for new strings in a known credential format, file names included. A string that the base SHA, or the head of the pull request, already holds is exempt, and so is a `test` product secret that the repository already holds in the same form. A hit is a repair finding that names the file, the line and the secret name, never the value. A hit that survives the last repair ends the run as SECRET_IN_PATCH, and a hit in a setup fails that setup part, so no setup pull request opens (GitHub issue 131, docs/specs/secret-in-patch.md, DI-21.275 to DI-21.288).
- A product has an optional cost cap per run and an optional monthly budget, both in USD. A run that reaches the cap ends as COST_CAP_REACHED, and Claude Code gets what is left of the cap through `--max-budget-usd`. When the monthly budget is spent, a new run waits as WAITING_FOR_BUDGET until an admin raises the budget or the UTC month turns. Open runs finish. Both are unset after the upgrade, so behaviour does not change until an admin sets one (GitHub issue 132, docs/specs/cost-limits.md, DI-21.289 to DI-21.300).

### Fixed

- A bring-current conflict in a lockfile, or in any other file the bootstrap reads, no longer fails the conflict follow-up run as FAILED_CONFIGURATION. The work sprite runs the bootstrap on the pull request head and then takes the conflicted merge. The implementer prompt names the conflicted files and tells the agent to regenerate a lockfile with the package manager's own install or lock command. A failure to apply the conflicted merge ends MERGE_CONFLICT_UNPREPARED, which names the files, and Factoree does not start the same conflict follow-up again for the same base and head (GitHub issue 154, DI-21.301 to DI-21.310).

## [0.27.0] - 2026-11-30

### Changed

- An agent session survives the worker that started it. On a worker shutdown, crash or lost heartbeat, the implementer, user validator, reviewer, refiner or finding triage activity leaves its process running in the Kiln, E2B or Sprites sandbox, and the next attempt, on any worker, waits on the same process and reports its result. Only the steps after the one it takes over run again, the run page shows an `agent_reattached` event, and the session row is `running` with its process id while the process runs. A stop, a hang resume and the cancel of an orphan work on any worker, and a run whose agent activity fails for good cancels the process its attempts left. This replaces the worker-stop retry of 0.25.2 (GitHub issues 12 and 13, docs/specs/agent-reattach.md, DI-21.260 to DI-21.266).

### Fixed

- Webhook health no longer warns of no Linear delivery on an install just upgraded to 0.26.0. The 24 hours count from the later of the last accepted Linear delivery and the time the install started to record webhook health (docs/specs/webhook-recovery.md, DI-21.267).

## [0.26.0] - 2026-11-30

### Added

- The worker serves `/healthz`, `/readyz` and `/metrics` on `FACTOREE_WORKER_PORT` (default 3001), on no Service or ingress. The chart gives the worker startup, liveness and readiness probes, an optional PodMonitor, and the compose file gives the worker and the API a healthcheck. `factoree_active_runs` reads the run table at scrape time, so a restart or a second worker no longer skews it. The quickstart lists the two scrape targets and three starter alerts (GitHub issue 129, docs/specs/worker-health-and-metrics.md, DI-21.247 to DI-21.251).
- Missed GitHub webhooks are recovered. A Temporal Schedule `github-redelivery` asks GitHub every 15 minutes for failed deliveries and has GitHub send each one again, up to 3 times and within 3 days. Each open PR workflow also reads its pull request from GitHub every 6 hours, and a PR workflow from an earlier release gets one wake-up that starts this. Install settings show Webhook health per source, including a webhook secret mismatch, and Linear warns after 24 hours with no delivery (GitHub issue 130, docs/specs/webhook-recovery.md, DI-21.252 to DI-21.259).

### Changed

- `checks/migrations.sh` refuses an unreleased migration that drops, renames or sets NOT NULL on a column, drops a table or a type, renames an enum value, or adds a NOT NULL column with no default, unless a `-- contract:` marker proves that the release it names no longer reads the object. A column leaves the Prisma schema through `@ignore` first (GitHub issue 55, docs/specs/migration-expand-contract.md, DI-21.243 to DI-21.246).

## [0.25.2] - 2026-11-30

### Fixed

- A reviewer change description over 600 characters no longer fails a run whose checks passed. Factoree cuts it at the last sentence end within the limit and records a `review_report_trimmed` run event (GitHub issue 142, DI-21.240).
- A worker shutdown during an implementer, validator, reviewer, refiner or triage session no longer fails the run as an agent fault. The session stops, its attempt is recorded as `worker_stopped`, and Temporal runs it again on another worker. A worker lost without a clean stop fails the run with an honest message (GitHub issue 143, DI-21.241).
- A pull request published as a draft of a failed run has a record and a PR workflow, so mentions, review app findings and checks on it reach Factoree. A draft opened before this release is recorded by its first pull request event (GitHub issue 144, DI-21.242).

## [0.25.1] - 2026-11-30

### Fixed

- Factoree commits carry the time of the publication as the author date and the committer date, not 1 January 1970 (DI-21.239).

## [0.25.0] - 2026-11-26

### Added

- The object store: the install's S3-compatible bucket in Install settings, for kept transcripts and evidence, with "Test object store" (docs/specs/s3-object-store.md, DI-21.235 to DI-21.238).
- The Evidence store choice in Install settings: Linear, the object store (S3) or the filesystem. S3 can be chosen once the object store test passes. A new artifact goes to the chosen store, and old artifacts stay where they are.
- Stable evidence links: `/artifacts/<id>` needs a Factoree sign-in as a member of the workspace, and redirects to a 5-minute presigned URL. Screenshots and videos get open links that need no sign-in, so they still show inline in Linear and GitHub.
- Evidence retention per product: video and traces older than N days leave the object store.
- An Artifacts section on the run page.
- The sign-in page returns to the page that sent the reader to it.

### Changed

- `FACTOREE_S3_*` env vars set the object store. The `FACTOREE_TRANSCRIPT_S3_*` names still work as aliases.
- `FACTOREE_EVIDENCE_STORAGE` accepts `s3` and has no default. When set, it locks the Evidence store choice.

## [0.24.0] - 2026-11-26

### Added

- The retro gateway: one Factoree MCP server per retro session, at `/retro-gateway/mcp` on the API, reached with a token bound to one retro, product and tenant. It ends with the session (docs/specs/retro-web-research.md, DI-21.229 to DI-21.234).
- Web research per product, off by default. With an Exa key, the retro agent searches the web (`web_search`) and reads the pages its own searches returned (`fetch_page`). Exa fetches the pages, so Factoree opens no site. Each result and page is stored as a web result with an id.
- Ticked tools: the signal source connection test lists the server's tools, read-only tools are ticked by default, and the retro agent calls ticked tools live. Each call is redacted and stored as a signal result.
- An idea finding can rest on web results alone. The Retro page marks it "web only" and lists each retro's searches, pages and live calls.
- The Exa key in Install settings. `FACTOREE_WEB_SEARCH_EXA_API_KEY` wins and locks the field.

### Changed

- The retro session turns off the runner's own web search and web fetch, and its egress adds the Factoree API host only when the gateway has a tool. Each session is capped at 20 searches, 40 pages and 50 signal calls, and the gateway cost counts toward the retro cost cap. The retro prompt is `retro@2`.

## [0.23.1] - 2026-11-26

### Fixed

- The retro settings response has a `saved` flag. The Retro page fills in the browser time zone only for a workspace that never saved its settings.
- An already proposed finding has `duplicateOfRetroId`. The Retro page links to the retro of the finding it repeats.
- Each retro event has an `at` time, and the Retro page shows it. An event recorded before 0.23.1 has no time.
- The retro list has pages of 25 with a `cursor`. The Retro page has "Load older retros".

## [0.23.0] - 2026-11-25

### Added

- The retro agent. A retro runs on a schedule or on Run now, outside any run, with one agent session per product. It reads the runs that ended since the last retro and the product's signal results, and proposes findings. Factoree keeps a finding only when it cites runs and signal results the session read (docs/specs/retro-agent.md, DI-21.221 to DI-21.226).
- Three finding kinds: a factory finding cites runs, an error finding cites production errors, and an idea finding cites analytics. Create issue makes a Linear issue in the product's team. Factory and error issues are delegated to Factoree. An idea issue is not delegated, and a human decides it.
- Signal sources: a product's MCP servers for errors or analytics, with the queries Factoree runs before each retro session. The token stays in the worker, and each result is redacted and stored with its SHA-256.
- The product goal, in markdown, tells the retro agent what the product must achieve and what to improve first.
- Keep transcripts stores the redacted, gzipped transcript of every agent session of a product, in Postgres or in an S3-compatible bucket from the install settings or `FACTOREE_TRANSCRIPT_S3_*`. Retro data retention deletes transcripts and signal results after 30 days by default (DI-21.227).
- The Retro page shows the retro settings, the next retro, each retro with its cost, events, findings and the first-pass rate, repairs per run, hung sessions and cost per run of each product. A running retro walks the factory floor (DI-21.228).

## [0.22.1] - 2026-11-25

### Fixed

- A bring-current run starts only when GitHub reports, at plan time, that the head is the recorded head, is behind its base, and still conflicts for a conflict update. A stale merge state in an event no longer starts a run that ends REPORTED after a few seconds with nothing done.
- The run page shows the final response of a run that ended REPORTED or ANSWERED. Before, that text was only in the Linear agent session, and the page of a short run was empty.

## [0.22.0] - 2026-11-25

### Added

- Factoree acts on every review app on its pull request, with no product setting. After the reviews of a head settle (2 minutes quiet, at most 30 minutes), one PR follow-up run takes the unresolved threads, check annotations and review bodies of each review app whose check is failure or neutral, or that has no check. A product deny list mutes an app (docs/specs/pr-feedback-loop.md, DI-21.206 to DI-21.211).
- A failed repository CI check on a Factoree pull request starts a PR follow-up run with the check output, annotations and job log tail, unless the same check fails on the base. The proof pack names the check as not covered by the config (DI-21.208).
- A comment that mentions the Factoree app from a user with write access, and a Linear reply while the pull request is open, are human decisions. Factoree adds 👀, and a question gets an answer with no commit: the run ends ANSWERED (`refiner@15`, DI-21.204, DI-21.211, DI-21.215).
- Factoree replies "Fixed in", "Done in" or the drop reason in each thread a run handled, and never resolves a thread (DI-21.216).
- The pull request body is for a human reviewer: summary, Where to look from the reviewer (`reviewer@7`), what was asked with results, Needs your eye with the preview link, what Factoree did not prove, and the run metadata in a collapsed block. Each verified push rewrites the owned block. The title is the work item title with the Linear key (docs/specs/pr-body-for-humans.md, DI-21.217 to DI-21.220).

### Changed

- The product setting "automatic follow-ups per PR" (default 3) replaces the fixed limit. At L4, auto-merge needs every review app check to pass on the verified head (DI-21.203, DI-21.212).

### Removed

- The PR reviewer product setting, and the proof pack lists of PR comments and passed-check suggestions (DI-21.213).

### Upgrade

- The GitHub App asks for Actions read and the events `issue_comment`, `pull_request_review_comment` and `pull_request_review_thread`. Accept them on the installation, or mentions and threads do not arrive.
- Migrations `20261224100000_review_apps` and `20261224110000_review_app_answers`.

## [0.21.8] - 2026-11-23

### Added

- "Copy product" on a product page creates a new pending product on a free Linear team with every setting, secret, host credential and context source of the source, and no repository. `POST /admin/products/:id/copy` (docs/specs/product-copy.md, DI-21.202).

## [0.21.7] - 2026-11-22

### Added

- A working floor station glows in its own colour, shakes a little and runs moving parts: a refinery ring, a prep piston, a workshop flywheel, a test bench scanner beam, a user lab lamp, an inspection beacon and a dock lamp (docs/specs/floor-active.md).

### Fixed

- The cyan glow strip sits flush on the front face of each machine.
- The repair belt joins the main belt at the workshop and at each check station, and glows red while a crate rides it.

## [0.21.6] - 2026-11-22

### Fixed

- The floor PR yard is a lighter concrete slab with a painted border, bay lines and corner bollards, so its crates read as standing in the yard (docs/specs/floor-growth.md).

## [0.21.5] - 2026-11-22

### Fixed

- The floor keeps full screen when the viewer switches between live and replay or between the day and the week.
- The PR yard fills its middle rows first, so a few crates stand in the yard and not against the belt.

### Changed

- Replay plays at 10× by default and jumps over the time when no run is on the line. The timeline marks each work item, a click plays it, and previous and next buttons step through them (docs/specs/floor-replay.md).

## [0.21.4] - 2026-11-22

### Fixed

- The floor stations follow the workflow order: prep before the refinery, so a crate never walks back. A crate no longer jumps when its step changes, and it stops under its machine as the camera shows it (docs/specs/floor-growth.md).
- The PR yard is a pad in front of the belt that shows 36 crates and counts the rest.

### Changed

- The floor shows a silo for every repository, up to about 200 per product, in a field behind the line; busy silos glow and show their names, and the pointer names any silo.

## [0.21.3] - 2026-11-22

### Fixed

- The floor product sign stays inside the stage and cuts a long product name with an ellipsis; hover or click shows it whole. Silo labels alternate below and above the silos, cut long names, and more than 6 repositories show as a "+N repositories" sign that opens the line panel (docs/specs/floor-growth.md).

## [0.21.2] - 2026-11-22

### Added

- The floor has a crew member at each station, props around each line, a silo per repository, and buildings that unlock at 5, 25, 100 and 250 merged pull requests of the product (docs/specs/floor-growth.md).
- `GET /admin/floor` returns `mergedTotal` per line and `repositories` per run.

### Changed

- The floor camera uses the concept angle and fits every line; crates are larger; the product sign is a compact plate in the line's front yard; the floor has a warm key light with soft shadows and a muted colour per station; crates are centred on the belt in line with their machine; a setup run shows a solid half-built building.

## [0.21.1] - 2026-11-22

### Added

- The factory floor has a full screen button, and the Floor page uses the whole main area. The sidebar collapses to icons on every page, and the browser remembers it (docs/specs/floor-full-screen.md, DI-21.197).
- A quiet live floor offers the replay of the last 7 days.

### Changed

- The floor draws the Kenney models with their own detail in the theme grey, closer stations and a higher camera, larger crates, and steam on working machines. Several runs in one step stand apart and stack, with a "+N" count.

### Fixed

- A GitHub token mint that answers 422 quotes GitHub's message and names the repositories it asked for, instead of always blaming a permission (FAC-103).

## [0.21.0] - 2026-11-21

### Added

- A Factoree check that the kernel killed out of memory, or that hit a full disk, is a sandbox fault. It spends no repair, ends the run FAILED_CONFIGURATION, and starts a setup run of the repository with the fault as input (docs/specs/sandbox-memory-and-size.md, DI-21.195). Kiln needs the console route of alternayte/kiln issue 33; without it Factoree reports "kernel log not available" and keeps the old behaviour on Kiln. E2B reads the kernel log as root.
- The sandbox image samples peak memory and disk. The setup report states the proof peaks next to the sandbox size, and `setup@17` caps SQL Server, Elasticsearch, OpenSearch, Keycloak and Kafka memory and proposes a sandbox size above 80% use.
- The Floor page shows a workspace as an isometric factory: one line per product, each run a crate that moves from intake through the stage machines, the shipping dock, the PR yard and the deploy gate, agents at their machines with what they do now, setup crews, a needs-a-human counter and a throughput graph. A click opens a bubble, then a read-only panel with the run page sections. Replay plays any window of up to 7 days at 1x to 120x (docs/specs/factory-floor.md, DI-21.196).
- The claude-code and opencode runners write a session pulse every 5 s: the role, the kind of the newest tool call and the last output time, never a tool input.
- Migration `add_factory_floor` adds triggers that record each run and setup status change. A run from before it replays with approximate times.

## [0.20.1] - 2026-11-21

### Fixed

- Contract command checks run a test tool the way the proven verify command does. The refiner and the validator get the verify commands. A plan command that runs a verify tool without the variables of that verify command goes back to the validator once for a correction (`refiner@14`, `user-validator@13`, DI-21.192, GitHub issue 93).
- A failed command check names the last lines of its output, and a check that ran a different command than the contract names both (DI-21.192).
- The run page and the Proof Pack show the same token kinds: uncached input, cache read, cache write, output and reasoning (DI-21.193, GitHub issue 90).

## [0.20.0] - 2026-11-21

### Added

- A repository whose `.factoree/config.yaml` claims an active product waits for a Linear workspace admin to accept it on the product page. A pending or rejected repository is no run target, sibling, change set member or build-ahead input, and gets no secret or credential. The page shows the requested secret names and the config commit, and the products list shows a pending count (DI-21.190).
- A run whose issue names a pending repository posts a Linear notice with a link to the product page. Accept starts a build-ahead of the repository.

### Changed

- A setup run started from the product page accepts the repository claim. The activate dialog lists the repositories that activation accepts.
- Migration `add_repository_membership` marks every existing repository accepted.

## [0.19.2] - 2026-11-21

### Fixed

- A for-your-eye screenshot of a white page now says why. The Proof Pack lists under the criterion whether the page is blank, the first console errors and the requests that failed or got a status of 400 or more (DI-21.188).
- The preview proxy drops a cookie Domain that does not cover the sandbox host, such as the company domain a cookie-auth package sets. The browser then keeps the sign-in cookie, and the app does not answer every call as signed out (DI-21.189).

### Changed

- `setup@16`: for an external identity provider, the setup agent adds a fake identity provider, or writes an app change. It never turns the sign-in off (DI-21.189).

## [0.19.1] - 2026-11-21

### Added

- The preview proxy: on Kiln and E2B, every preview runs behind a proxy in the sandbox that sends each request as `localhost:<port>`, with Host, Origin, Referer and X-Forwarded-Host rewritten, and redirects and cookies sent back to the public host. Vite, webpack-dev-server, Next.js, Rails, Django and Phoenix need no allowed-hosts setting, and a preview that listens on localhost alone works (`docs/specs/preview-host-and-e2b-egress.md`, GitHub issue 81, `setup@15`).
- E2B sandboxes keep a DNS log. Faults and setup reports on E2B name the hosts the allow list denied, and the E2B setup bootstrap allows only the hosts the setup session reached, as on Kiln (GitHub issue 86).

### Removed

- The preview environment of 0.19.0: `FACTOREE_PREVIEW_URL`, `FACTOREE_PREVIEW_HOST` and `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`. The preview proxy replaces them.

### Changed

- A silent session whose processes still use CPU time is not hung before 35 minutes, on every runner. opencode, the default runner, no longer stops a long test suite at the silence limit. The `session_hung` event says whether the processes used CPU time (GitHub issue 84).
- Context resolution, preparation, verify and the setup session and proof heartbeat, so a dead worker is found in 2 minutes, not after up to 2 hours (GitHub issue 54).
- The worker waits 8 seconds for short activities to end before a shutdown cancels them (GitHub issue 13).

## [0.19.0] - 2026-11-20

### Added

- The setup agent lists each stack it finds and leaves out, with the command it ran and its output. The setup report lists each one under "Not proven, so left out" as `stack <name> (not proposed)`, and the next setup tries it again (GitHub issue 82, `setup@14`).
- The preview command gets `FACTOREE_PREVIEW_URL`, `FACTOREE_PREVIEW_HOST` and `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS`, so a Vite dev server accepts the exposed host (GitHub issue 81).

### Changed

- A claude session that waits on an open tool call, such as a long test suite, is hung only after 35 minutes of silence. Claude Code runs a shell command for up to 30 minutes. The `session_hung` event names the open call and how long it ran. A hung setup session gets one fresh session (GitHub issue 84).
- The setup prompt says that the verify commands and the preview reach only `sandbox.allowedDomains`, and tells the agent to pull each image a test starts in the bootstrap (GitHub issue 86).
- The suggested redirect host of `nuget.pkg.github.com` is `nugetregistryv2prod.blob.core.windows.net`. The npm, Maven and RubyGems hosts get their `registryv2prod` blob host too (GitHub issue 83).

### Fixed

- A repository with thousands of files no longer times out in `RESOLVING_CONTEXT`. The tree listing fetches no blob, and the sizes of the kept files come in one batch (GitHub issue 85).
- A preview that does not become ready names the status and the start of the body of the last poll (GitHub issue 81).
- A failed verify command with Docker names the image pulls that dockerd logged as failed. A setup report on a provider that records no egress says that it names no blocked host (GitHub issue 86).

## [0.18.0] - 2026-11-20

### Added

- Derived hosts: before a setup starts, Factoree reads the hosts that the repository's committed files name, from the registry config files (`.npmrc`, `.yarnrc.yml`, `NuGet.config`, `pip.conf`, `pyproject.toml`, Maven, Gradle and Cargo), the lockfiles, the git dependencies and the CI workflows. The setup start lists each host that no allow list or host credential covers, with "Add all to product allow list" and "Add host credential", which opens the form with the host filled in. The setup report lists the hosts still uncovered (`docs/specs/private-stack-onboarding.md`).
- The warm proof: after the cold proof of the bootstrap, setup takes a snapshot of its proof sandbox, restores it, and runs the bootstrap, the services and the rest of the proof there, as every work sprite starts. A bootstrap that fails only after a restore fails the setup with "The bootstrap failed after a warm restore". The setup history shows the warm proof time (GitHub issue 59).
- An `http` check can send up to 4 setup requests before its check request, and can poll the check request for up to 120 seconds (`docs/specs/check-faults.md`, GitHub issue 48).
- A browser or http check that passed in an earlier attempt with the same plan entry, and fails now while the reviewer passes the change, is UNSTABLE: it spends no repair, and the run publishes a draft pull request that lists it first (GitHub issue 49).

### Changed

- The setup agent takes the bootstrap and verify commands from the CI workflows first, then the devcontainer, the Dockerfile and the task runner, and the setup report cites the source of each part (`setup@13`).
- The setup proof runs the bootstrap exactly as a run does, with the same script and the same timeout. A run bootstrap now stops after 30 minutes (GitHub pull request 63).
- An unreachable host credential host or derived host fails with a message that sandboxes reach public-internet hosts only, and names the registries a sandbox can reach.
- The refiner gives `browser` to a criterion that a page action starts, and `http` to one that needs earlier requests or a wait (`refiner@13`). The validator prompt states that `expectText` and `expectVisible` wait, and that an expect step asserts only the state its criterion names (`user-validator@12`).

### Fixed

- `expectText` waits for the text up to the step limit, as Playwright's `toContainText` does, and its failure names the last text seen and the time waited (GitHub issue 47).

## [0.17.0] - 2026-11-19

### Added

- Drain mode: an install-wide switch for a release that open runs cannot replay. While it is on, each new run, follow-up run, PR follow-up run and bring-current run waits as WAITING_FOR_UPDATE, Linear says that it starts after the update, and every open run finishes. Install settings list the open runs. A worker of a newer release turns drain mode off at boot and starts the waiting runs; a restart of the same release does not (`docs/specs/drain-mode.md`).

## [0.16.0] - 2026-11-19

### Added

- Each new run records the release that started it in its Temporal memo, `factoreeRelease`. `factoree upgrade-check` lists the open runs and fails with exit code 78 when one came from a release that this one cannot replay. It names each run with its work item and its Run page. The worker runs the check before it polls and exits 78 when it fails, and the Helm chart runs it in a pre-upgrade hook (`docs/specs/run-workflow-structure.md`).
- A session that cannot reach the model provider ends within about a minute, retries in a fresh session and then in a fresh sandbox, and fails the run with `PROVIDER_UNREACHABLE` in the new category `INFRASTRUCTURE` after the third failure. Only the CLI's own error counts: a Claude `api_retry` event with a null `error_status`, a failed `result` event, or assistant text that starts with `API Error:`, each with a connectivity code (`EAI_AGAIN`, `ENOTFOUND`, `ECONNRESET`, `ETIMEDOUT`). A 429 or 529 retry, a tool result and a quoted error never count. The fast-fail needs 3 consecutive connectivity events and fires 60 seconds after the first one, while the CLI keeps retrying. The failure message carries the provider detail, trimmed to 1,000 characters. The session row shows the outcome `unreachable` (`docs/specs/provider-unreachable.md`, GitHub issue 61).

### Changed

- The run workflow is split by run kind. `agentRunWorkflow` dispatches to one story per kind (new run, PR follow-up run, bring-current run) in `src/workflows/agent-run/stories`, and the stories call shared stages in `src/workflows/agent-run/stages`. No stage names a run kind (`checks/run-kind.sh`), and no file in `src/workflows` passes 800 lines (ESLint). Every recorded history replays, and every run takes the same path and sends the same Linear posts (`docs/specs/run-workflow-structure.md`).
- An upgrade to 0.16.0 needs no open runs. The run workflow no longer holds the old branch of its 27 `patched` gates, so a run that an earlier release started cannot replay. Stop or finish each open run before the upgrade (`docs/quickstart.md`, section 10).
- The `IMPLEMENTATION_FAILED` message carries the agent output, so the post names the real cause.
- A work sandbox that replaces an earlier one after an outage keeps the frozen skill resolution and the PR head, the siblings, the targets and the context. A failed release of the old sandbox no longer ends the run.

### Fixed

- A validator whose resumed session cannot reach the provider no longer starts a fallback session.

## [0.15.0] - 2026-11-19

### Added

- Run diagnostics (`docs/specs/run-diagnostics.md`). Factoree records each fault and each Factoree decision of a run or a setup run as a run event: a session that failed or hung, a failed bootstrap, compose stack, verify command or setup proof part, a rejected validation plan or refiner proposal, a selector re-check, an unstable check, a retry, a repair and the end of the run. A fault event holds the exit code, the redacted output tail, the hosts the Kiln egress log denied and the host hints: the hosts in the output that the allow list does not hold.
- `GET /admin/runs/:id/events` and `GET /admin/repository-setups/:id/events` list the events in order. `GET /admin/runs/:id` and the setup history entries carry a `diagnosis`: how a failed run or setup ended and the event that caused it. An agent with a `fct_` API key reads both.
- The Run page shows the diagnosis and the events. The setup history page shows them per setup. The Linear failure post links to the Run page.

### Fixed

- A PR workflow test no longer fails when it reads its child run before the child exists.

## [0.14.0] - 2026-11-19

### Changed

- A context conflict needs a cited disagreement (`docs/specs/context-authority-and-cited-conflicts.md`, GitHub issue 60). The refiner reports two context items that disagree, each with a quoted passage, and Factoree checks both quotes in the pinned content. The ladder resolves a pair of two classes. A pair of one class asks a human, with both quotes, and "neither" settles it. Two documents that only share a word never stop a run.
- `context.authority` in `.factoree/config.yaml` lists the Markdown files that carry architecture authority, at any path. Every other file under `docs/` is documentation: the agents read it, and it never enters a conflict. A repository with no list has no architecture documentation under `docs/`. `setup@12` proposes the list.
- An ADR counts as accepted only when its status says so. A superseded, deprecated or rejected ADR is not selected. A proposed ADR, or one with no status, is documentation.

### Fixed

- `func bundles download` of Azure Functions Core Tools runs in a Kiln or E2B sandbox. The base environment sets `FUNCTIONS_CORE_TOOLS_OFFLINE=false`, so the CLI skips its 2-second network probe (GitHub issue 65).
- An E2B sandbox confirms its new egress rules with one HTTPS request before the next command runs (GitHub issue 59).

## [0.13.0] - 2026-11-18

### Added

- Change sets: one run changes two or more repositories of one product, with one work sprite, one validation contract, one review and one proof pack (`docs/specs/change-sets.md`, GitHub PR 58). The starting set is every repository the issue names, or every repository the Linear project maps to.
- The refiner reads the other product repositories read-only and adds a target when it cites the file and line that need the change. It records the provider and consumer edges, and the merge order follows them.
- A warm snapshot can hold a set. Build-ahead keeps a set snapshot current once a run used the set.
- A fake in `.factoree/compose.yaml` can name the product repository that serves it with the label `factoree.fake.repository`. A wired pair runs together in the check sprite, and each consumer is checked at its base against the provider patches.
- All-or-nothing publication: Factoree checks every target before any push, opens one linked pull request per target with the merge order, and closes the opened ones if a later target fails.
- The commit status `factoree/change-set` on each consumer pull request shows whether its providers have merged. It informs; at L4, Factoree auto-merges a consumer only after every provider has merged.
- A PR follow-up run on any pull request of a set runs as a set and pushes only to the targets that changed. The limit of 3 PR reviewer follow-ups counts per set.

### Changed

- The runs API returns a list of targets per run, and the runs list and the run page show each target with its base, its pull request and its state. `Run.pullRequestUrl` and the other single-target fields are gone.
- The GitHub App manifest asks for Commit statuses write. An existing install changes the permission in the App settings and accepts it on the installation.
- The upgrade migrates the run facts to the run targets and is not backward compatible: drain the worker before the upgrade.

## [0.12.0] - 2026-11-17

### Added

- A PR workflow per published pull request takes its review, check, status, conflict, merge and deploy events after the run ends READY_FOR_HUMAN (`docs/specs/pr-review-merge-and-deploy.md`, GitHub PR 57).
- L4 autonomy. Factoree turns on GitHub auto-merge when its checks, the PR reviewer check and every review pass on the verified head, and the repository rules decide the merge. L4 acts only on a repository that allows auto-merge and whose base branch has a rule; otherwise the pull request stays as at L3 and the product page names the missing setting.
- A PR reviewer per product: the GitHub App slug and the check name. A failed check starts finding triage in a fresh reviewer session, which keeps only findings with a defect, a rule and evidence and answers each dropped finding on the PR. A kept finding, or a human "request changes" review, starts a PR follow-up run that pushes one new verified commit to the same branch. At most 3 reviewer follow-ups per pull request.
- Bring current: on a conflict, or before an L4 merge when the base branch must be up to date, Factoree merges the base into the branch, checks it with the frozen contract and the stored validation plan, and pushes the merge commit only after the checks pass.
- Deploy reports: a deployment of a base-branch commit that holds the merge commit posts the environment and the commit in Linear and amends the proof pack. A failed deploy moves the issue back from completed and posts the commit range and the job log; a reply starts a follow-up run.
- The product page names each GitHub App permission or event that the installation has not accepted.

### Changed

- The GitHub App manifest adds Checks read, Commit statuses read and the `pull_request_review`, `check_run` and `status` events. An existing install adds them in the App settings and accepts them on the installation.

## [0.11.0] - 2026-11-17

### Added

- Host credentials on the product page: a registry login, a header for a package feed, or GitHub git access to listed repositories. The sandbox provider adds each credential to matching requests outside the sandbox, in every phase, so a bootstrap restores private GitHub Packages npm, NuGet, Maven and RubyGems packages, a compose stack pulls private `ghcr.io` images, and `go mod download` fetches private modules, with no token in the sandbox (`docs/specs/host-credentials.md`, GitHub issue 51).
- Each host credential holds up to 4 redirect hosts, which a download reaches with no key. The form suggests them for GitHub Packages hosts.
- A product with host credentials fails at preparation with `CONFIGURATION_INVALID` on a provider that cannot bind them, or when a credential host does not resolve or connect from the provider.
- `setup@10` names the credential hosts, and the setup report lists the ones the session reached.

## [0.10.1] - 2026-11-17

### Fixed

- `mise install` of an aqua tool, such as uv, works in a setup sandbox. The ecosystem host list holds `tuf-repo-cdn.sigstore.dev`, so mise verifies the GitHub artifact attestation instead of refusing the install. It also holds `releases.astral.sh`, from which the uv installer script downloads.
- An Azure Functions app can run a preview. The ecosystem host list holds `cdn.functions.azure.com`, from which the Functions host downloads its extension bundle.
- A .NET process starts in the sandbox. The sandbox image holds `libicu72`; without it, `dotnet` and the Azure Functions host stopped at start with "Couldn't find a valid ICU package".
- The setup prompt states the limits of `preview.timeoutSeconds` and `services.waitTimeoutSeconds`, and its example preview timeout is below the limit. A setup agent proposed a timeout over 600, and Factoree refused the whole configuration after the session.

## [0.10.0] - 2026-11-12

### Added

- A work item that Linear marks as blocked by an open issue starts no run. The run waits as `WAITING_FOR_BLOCKERS`, and Factoree starts it from the default-branch head when every blocker is completed or canceled. Removing the relation in Linear starts it at once (`docs/specs/blocked-by-wait.md`, GitHub issue 40).
- A failed run can publish its last patch as a draft pull request. Pick "Publish as draft" in Linear, reply `publish as draft`, or use the button on the run page. The body lists the checks that did not pass, and the run ends as `DRAFT_PUBLISHED` (`docs/specs/draft-of-failed-run.md`, GitHub issue 41).
- A criterion that a person judges by eye gets a screenshot under "Needs your eye" in the proof pack, and no pass or fail. A browser check that fails only on its selector gets one selector re-check, which spends no repair (`docs/specs/by-eye-criteria-and-selector-recheck.md`, GitHub issue 42).
- The product settings "Refiner criteria limit" (default 20) and "Repair budget". `repair.maxAttempts` in `.factoree/config.yaml` overrides the product repair budget when the file sets it (GitHub issues 39 and 43).
- A workspace admin can stop a run from the run page, after a confirmation (GitHub issue 45).
- `validation.browser.stepTimeoutSeconds`, `validation.browser.scenarioTimeoutSeconds` and `preview.readySelector` in `.factoree/config.yaml` (GitHub issue 44).

### Changed

- The refiner prompt states the criteria and question limits. A proposal over a limit gets one correction round, and a run that stays over it asks the human to split the issue (GitHub issue 39).
- A failure message after the repair budget is spent names the budget and where it is set (GitHub issue 43).
- A validation plan that selects by a styling class goes back to the validator for correction (GitHub issue 42).
- `repair.maxAttempts` has no default in `.factoree/config.yaml`. A file without it uses the product repair budget, which is 2 by default.

### Fixed

- A browser step waits at most 30 s and a scenario at most 3 min, not a share of the whole run budget. A click or fill waits until the page is ready. The worker log names each step that times out (GitHub issue 44).
- A stop reaches the browser checks, so the run ends as `CANCELLED` within seconds (GitHub issue 44).

## [0.9.2] - 2026-11-12

### Fixed

- The Temporal UI links of the run page and the setup history page use the namespace in `FACTOREE_TEMPORAL_NAMESPACE`, not `default`. Set it on the API as well as on the worker.
- A run on a private repository no longer stops at context discovery. The tree and blob reads of the `blob:none` mirror fetch missing blobs from GitHub with the read-only credential (GitHub issue 38).
- An opencode session on an `azure/claude-*` model gets `AZURE_API_KEY`. opencode 1.19.5 asked for `ANTHROPIC_API_KEY`, because Azure names two environment variables (GitHub issue 37).
- A setup whose agent session failed names the redacted agent error after "The setup agent wrote no .factoree/config.yaml." (GitHub issue 37).

## [0.9.1] - 2026-11-11

### Fixed

- A sandbox delete that fails at the provider no longer counts as done. The sandbox keeps its lease with the failure time, and the reaper deletes it again on each pass, so E2B, Kiln and Sprites sandboxes no longer leak. A provider answer that the sandbox is already gone still counts as deleted (DI-21.63).

## [0.9.0] - 2026-11-10

### Added

- The install lists several sandbox providers, such as two Kiln hosts and E2B cloud, each with its own live sandbox limit, size, priority and enabled state. Settings > Install adds, edits, disables and deletes them. A run picks one provider when it starts, holds 3 slots there for its work sprite and check sprites, and keeps it to the end. It takes the best priority with room, spreads over providers of equal priority, and spills to a worse priority only when the better ones are full (DI-21.57 to DI-21.59).
- A product can limit its runs to some providers. An empty choice allows every provider (DI-21.62).
- Build-ahead keeps a warm snapshot of each repository on every provider its product allows. A failed build-ahead on a provider shows on the repository list, and runs of that repository prefer another provider (DI-21.61).
- A work sprite create that fails at its provider marks the provider down for 5 minutes, and the run selects another one (DI-21.60).
- The run page and the proof pack name the sandbox provider of the run.

### Changed

- The install settings keep only the sandbox image and its registry login. The migration moves the stored provider into the provider list, with its id as its type name, so running workflows and existing warm snapshots keep working.

## [0.8.3] - 2026-11-10

### Changed

- The run duration leaves out the time a run waited for a run slot (QUEUED) or a sandbox slot. The runs list and the run page show the wait apart, and the proof pack usage line names it. A wait for a sandbox slot no longer uses the run budget, as a wait in QUEUED already did not (DI-21.56).

## [0.8.2] - 2026-11-10

### Fixed

- The human comment that starts an agent session, such as "@factoree run this again, and …", reaches the run as Work Item text. 0.8.1 dropped it with the session thread (DI-21.55).
- The refiner and its gate read the human comments as Work Item text, so a criterion a comment states freezes instead of being listed as not built (DI-21.54).

## [0.8.1] - 2026-11-10

### Fixed

- An issue image reaches the run. The agent session webhook sends it as a `<linear-image>` tag with a signed URL, not as markdown, so 0.8.0 listed it under "Links not read" (DI-21.53).
- The description, the comments and the images of an issue never raise a context conflict with each other. A later sentence supersedes an earlier one (DI-21.53).

## [0.8.0] - 2026-11-10

### Added

- An llms.txt context source. MCP answers over server-sent events work. The work sprite receives each external context item as a hash-checked file under `$HOME/.factoree/context`, and the prompts name each file and hold no content (DI-21.34 to DI-21.38).
- A run reads the human comments, the images and the known-host links of its issue. Images are frozen with their hash and delivered to the refiner, implementer, user validator and reviewer. A run stops before preparation when a role model cannot read images; the reply "ignore the images" continues without the check. Reading a linked GitHub issue needs the App permission Issues: Read (DI-21.39 to DI-21.45).
- Factoree moves the Linear issue to started when a run starts, back when the run ends without a pull request or every pull request closes, and to completed when every pull request merges. It attaches the pull request to the issue. An App created before this release must subscribe to Pull request events (DI-21.46 to DI-21.52).

### Changed

- A run that needs a host outside its egress allow list ends FAILED_CONFIGURATION and names the host. The agent prompts state the effective allow list, and the reviewer blocks a hand-built stand-in for a named tool or package (DI-21.46 to DI-21.48).

## [0.7.4] - 2026-11-10

### Fixed

- A change to a GitHub Actions workflow publishes. The publication token asks for `workflows: write` only when the patch edits `.github/workflows/`, and a missing permission fails with a message that names it. The App manifest asks for Workflows. An App created before this release needs Workflows added in its settings and accepted on each installation (DI-21.33).
- A publication failure posts its cause. A failure post lists no repaired failure when the newest attempt passed every check (DI-21.33).

## [0.7.3] - 2026-11-10

### Fixed

- Docker uses overlay2 in an E2B sandbox, whose root is ext4. vfs filled the 13 GB disk with the images of one compose stack (DI-21.31).

### Changed

- A reply after a configuration failure starts a follow-up run. The failure post asks for the repair of the configuration or the sandbox first (DI-21.32).

## [0.7.2] - 2026-11-10

### Fixed

- A container starts under rootless Docker in an E2B sandbox. `factoree-docker-start` sets the cgroupfs driver, so dockerd uses no cgroup, as on Kiln. The sandbox image masks the root Docker and containerd services that systemd started in an E2B guest (DI-21.30).

## [0.7.1] - 2026-11-10

### Fixed

- Rootless Docker starts in an E2B sandbox. The adapter opens `/dev/net/tun` and `/dev/fuse` as root after each create and restore, as Kiln does in its guest (DI-21.29).

## [0.7.0] - 2026-11-10

### Added

- Claude Code is a runner. A Product selects the runner, the model and the effort of each role, with a default and a per-role override. The sandbox image holds Claude Code 2.1.319, root-owned, with updates and telemetry off. A claude role needs the runner credential `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`, and its API host joins the agent-phase allow list (DI-21.24 to DI-21.26).
- The product page shows one row per role and a model picker: the runner, a searchable model list from the models.dev catalog, only the efforts the model takes, and the key name of the provider with Add key. A save refuses an effort the listed model does not take. `GET /admin/model-catalog` serves the catalog, which the API refreshes daily (DI-21.27).
- An opencode session reads its model from the same catalog. A model id typed by hand that the catalog lacks still runs (DI-21.28).

### Changed

- The `agents` block of `.factoree/config.yaml` is ignored. The setup report says so, and a setup removes it.

## [0.6.15] - 2026-11-09

### Changed

- The reviewer's check sprite builds while deterministic verification runs, so the reviewer starts as soon as verify passes. A failed verify destroys that sprite in the background, and the repair starts at once (DI-21.23).

## [0.6.14] - 2026-11-09

### Changed

- A Run that ends `CONFIGURATION_INVALID` keeps the cause after the fixed sentence: "Cause: " and the error text of the step that failed, such as the bootstrap exit code and its output tail, clipped to 2,000 characters and redacted (DI-21.22).
- A Run that ends `INTERNAL_ERROR` stores "Factoree stopped the Run because of an internal error. Cause: …" and posts it to the Linear agent session with the follow-up reply prompt (DI-21.22).
- The compose Temporal keeps closed workflows for 7 days instead of 1. A one-shot `temporal-retention` service updates an existing namespace (DI-21.22).

## [0.6.13] - 2026-11-06

### Added

- A setup computes its setup input key from the default-branch head SHA and the rendered setup prompt before any sandbox starts. When the newest ended setup of the repository is `unchanged` with the same key, the setup skips its session and copies that report: "no change (skipped)" (DI-21.21).
- The setup session sandbox starts from the repository's warm snapshot of the current Kiln template. The bootstrap allow list then keeps the existing hosts beside the hosts the session reached. The proof sandbox stays cold (DI-21.21).
- The setup history page of each repository ("History" on the product page) lists every setup with its total, agent and proof time, cost, tokens, turns, model and tool time, warm, cold or skipped, the pull request, the Temporal run and the report with its app-change issues (DI-21.21).

### Changed

- The setup prompt is `setup@7`. It holds the repository instruction file (AGENTS.md, else CLAUDE.md, else CONTRIBUTING.md, capped at 64 KB) under the setup rules, and on a configured repository it limits the agent's own runs to the parts it changes and their dependents (DI-21.21).

## [0.6.12] - 2026-11-06

### Fixed

- A setup whose agent keeps the config on the default branch no longer fails on an empty patch. Factoree proves that config as it is and ends the setup as `unchanged` ("no change" on the product page), with no pull request (DI-21.20).
- An `unchanged` setup creates and delegates its app-change issues when it ends, because no merge ever comes for it (DI-21.20).
- A merged setup creates no app-change issues when a newer setup of the repository holds a report, so an old report creates no duplicate issues (DI-21.20).
- The setup report no longer lists the sandbox's own hostname, or another name with no dot, as a denied host (DI-21.20).

### Changed

- The setup prompt is `setup@6`. It lists the app changes with an open issue, so the agent repeats a still-needed change word for word and Factoree dedupes it (DI-21.20).

## [0.6.11] - 2026-11-06

### Added

- A merged setup creates a Linear issue for each app change in its report and delegates it to Factoree. The product setting "App change issues" creates one issue per change (the default) or one for all. Factoree reads the merge from each push to the default branch and the GitHub pull request state, so the GitHub App needs no new event (DI-21.19).
- Factoree stores each app-change issue and creates no second issue for a change an open issue requests. The setup report names such a change as "already requested" (DI-21.19).
- When every app-change issue of a setup has ended and one of their pull requests merged, Factoree runs the setup of the repository again, so it can add the fakes the changes made possible (DI-21.19).
- The repository list on the product page has a filter and scrolls in a bounded area. Each setup button shows a spinner while its request runs.

### Changed

- A registered repository reads "active" on the product page, whatever its latest setup says. It read "pull request open" after its setup pull request merged.
- The setup prompt (`setup@5`) tells the agent that each app-change line becomes a Linear issue, and to never name a denied host there.

### Fixed

- The product save bar ends the page. It stopped between the product form and the repository list.

## [0.6.10] - 2026-11-06

### Changed

- A setup run gives its agent the parts the previous setup of the repository could not prove, with their reasons. The setup prompt (`setup@4`) asks it to try them again and to add every part the config lacks: a test command, the accounts, the fakes. A setup pull request holds only the proven parts, so the next run had kept that config as it was (DI-21.18).

## [0.6.9] - 2026-11-06

### Fixed

- A repository with no `agents` block runs every role on opencode, the runner the sandbox image ships. The validator and the reviewer defaulted to `claude`, so the refiner of FAC-74 failed with `sh: 1: claude: not found` (DI-21.17).
- A runner session that exits 127 ends the Run as a configuration error that names the runner and the shell output, not as "The refiner wrote no proposal" (DI-21.17).

## [0.6.8] - 2026-11-05

### Fixed

- An account sign-in gives each step what is left of its 60-second budget, not an equal share. A setup proof failed the first `fill` on a cold app after 12 s, on a correct selector (DI-21.16).

## [0.6.7] - 2026-11-05

### Fixed

- Every sandbox command reads `.factoree/mise.toml` through `MISE_CONFIG_FILE`, so the toolchains a setup names are on the path in the bootstrap, the verify commands, the seed, the preview and the agent sessions. A setup proof failed with `dotnet: not found` because mise reads no `.factoree/mise.toml` by itself.
- The setup agent prompt (`setup@3`) says that the proof sandbox holds only the repository and `.factoree/`, so nothing the session installs globally carries over.

## [0.6.6] - 2026-11-05

### Changed

- A setup run records the turns of its agent session, the longest turn, and the time spent on the model and in tools.
- The setup agent prompt (`setup@2`) says that the preview must listen on every interface, that agent-browser checks each account's sign-in against the running preview, and that the session stops after 60 minutes.
- A release reuses the sandbox image of the last release when nothing under `sandbox/` changed, so its Kiln template and warm snapshots stay valid. The first release with this change still builds one.

### Fixed

- A preview that never answers says when it listens on loopback only, or when nothing listens on its port.
- The setup report shows the first error of a failed command, not only the last lines, so a failed test run names its reason.

## [0.6.5] - 2026-11-05

### Fixed

- Rootless Docker starts in a Kiln sandbox. The sandbox image now holds `/etc/hosts`, which rootlesskit needs and a Kiln guest lacks. On Kiln v0.16.2 it starts in about 23 s and runs a Postgres stack on `localhost`.
- A setup sandbox can pull images from Docker Hub, which now also serves image data from `production.cloudfront.docker.com`.

## [0.6.4] - 2026-11-05

### Changed

- The sandbox image needs Kiln v0.16.2 or later for Docker. An older Kiln left `/dev/net/tun` closed to the sandbox user, so rootless Docker could not set up its network. This release has a new sandbox image digest, so Kiln builds a new template and each repository starts cold once.
- The sandbox environment turns off .NET CLI telemetry and its first-run banner.

## [0.6.3] - 2026-11-05

### Changed

- The sandbox image needs Kiln v0.16.1 or later for Docker. An older Kiln built templates without the setuid bit of `newuidmap`, so rootless Docker did not start. This release has a new sandbox image digest, so Kiln builds a new template and each repository starts cold once.
- The ecosystem host list no longer holds the certificate revocation hosts. NuGet checks revocation offline in the sandbox, so no tool used them.

## [0.6.2] - 2026-11-05

### Fixed

- `dotnet restore` in a sandbox no longer waits minutes on certificate revocation checks. The sandbox environment sets `NUGET_CERT_REVOCATION_MODE=offline`, because the Kiln egress filter drops the plain HTTP requests these checks make. NuGet still verifies each package signature.

## [0.6.1] - 2026-11-05

### Fixed

- A setup sandbox reaches the download hosts of common stacks: `dot.net` and the NuGet signature revocation hosts for .NET, Bun, Deno, JSR, Prisma, Playwright and Cypress downloads for TypeScript, Poetry and conda for Python, the Gradle wrapper, Google Maven and the JDK vendors for Java and Kotlin, rustup, Composer, GCR, ECR Public and raw GitHub files. The first anthology setup was denied `dot.net`.

## [0.6.0] - 2026-11-05

### Added

- A setup run writes the Factoree config of a repository. On the product page, under Repositories, an operator starts a setup for one or more repositories the GitHub App can read. A setup agent writes `.factoree/` in a sandbox, Factoree proves each part in a fresh sandbox (the bootstrap, each verify command, the services and the seed, the preview, each account) and opens a pull request with the parts that passed and a report of the parts that did not. A host the sandbox was denied can go on the product allow list with one click.
- A repository can run its compose stack. The sandbox image runs rootless Docker and Docker Compose as the sandbox user, and `services` in the config names the compose file, the profiles and a seed command. The stack starts before the bootstrap and is part of the warm snapshot. `docker: true` gives Testcontainers a socket without a stack.
- `bootstrap.keyFiles` names the lockfiles and toolchain files that key the warm snapshot, so a change to one starts a build-ahead. The sandbox image holds mise for toolchains the image lacks. `bootstrap.allowedDomains` gives ecosystem hosts to the bootstrap phase only.
- `accounts` in the config names users the seed creates. A browser plan entry with `"as"` starts signed in, and Factoree signs each account in once per check sprite. A fake external API, a compose service labelled `factoree.fake`, is named to the validator and in the proof pack.

### Changed

- A delegation in a product with no repository answers with the link to the product page instead of an empty target question.
- A build-ahead that fails on the config marks the repository "Needs setup" on the product page.
- The sandbox image needs Kiln v0.15.0 or later for overlay2 storage. On an older Kiln, Docker stores its data with vfs, which is slower.

## [0.5.0] - 2026-11-05

### Added

- A browser step in a Validation Plan can hold the requests that match a URL glob until a release step, or fail them with an HTTP error status or a network error. A held request releases itself after 30 seconds. A screenshot of a loading state is then the same on every run, and a plan can prove an error state with the real page code. No step invents a response body. The proof pack marks an assertion whose plan injected a failed request.

### Changed

- A follow-up run whose reply replaced the browser checks of the failed run says so in its proof pack, under Needs your attention, because it captures no visual evidence.

## [0.4.1] - 2026-11-04

### Fixed

- A follow-up run reused the row of the failed run it follows up and ended on an internal error. The run now records the workflow id it runs under, so a follow-up run gets a row of its own.

## [0.4.0] - 2026-11-04

### Added

- A failed run posts what blocked it, from its recorded assertion results and review findings, and example replies. A reply in the same Linear agent session starts a follow-up run that refines the issue again with the reply as the highest decision, so the reply can drop or change a criterion. The follow-up run sees the facts and the last patch of the failed run, and starts from the base with a new repair budget.
- A browser assertion that fails runs once more in the same check sprite. When the second run passes, the assertion is unstable: it spends no repair, the pull request is a draft, and the proof pack lists it first under Needs your attention.

### Changed

- A reply after a run that succeeded, was cancelled or failed on its configuration gets one line in Linear and starts no run.

## [0.3.0] - 2026-11-04

### Added

- A Runs page lists every run of a workspace, newest first, with its work item, status, duration, cost, repairs and pull request, filtered by product and status. A run page shows why the run ended, its stage timeline, every agent session with tokens, cost, model time and tool time, the assertion results of each attempt, the review findings and the skills.
- An admin opens the Temporal UI at `/temporal` with the Factoree sign-in. It is read-only, and everyone else gets 404. The compose stack and the Helm chart run it with no published port.

### Changed

- The control plane UI uses the width of a desktop screen: content up to 1440 px, centered, with the product page and the install settings in two columns.

## [0.2.2] - 2026-11-04

### Added

- When a failed check starts a repair, Factoree posts one line to Linear with the repair number, the reason and the number of findings the implementer receives. A long repair no longer looks dead, and Linear no longer marks the agent session stale.

## [0.2.1] - 2026-11-04

### Fixed

- The usage of an opencode session with a large transcript was lost. opencode cuts off a large `opencode export` written to a pipe (anomalyco/opencode#57266), so the export arrived as invalid JSON. Factoree now writes the export to a file in the sandbox and reads the file. The session keeps its cost, tokens, model time, tool time and the skills it loaded.

## [0.2.0] - 2026-11-04

Faster runs, skills from a skill registry, and E2B as a sandbox provider.

### Added

- A skill registry per product. Skael is the first kind. The product names the registry URL and an optional set, and the service key is the product secret `SKILL_REGISTRY_KEY`. An empty set gives every released skill. Saving resolves the registry once and refuses a setting that does not resolve.
- For each run, the worker resolves the registry, checks the SHA-256 of every skill archive and unpacks the skills outside the repository checkout of the work sprite. The sandbox gets no key and no route to the registry. Repository skills rank first, then registry skills, then organization skills.
- The run records the set, the resolution id and each skill it received, with its version and digest, in `run_skill`.
- Factoree reports the skills each implementer session loaded and the run outcome to the registry.
- The implementer may write one skill proposal. It never reaches the pull request. Factoree sends it to the registry, or as a pull request to the organization skills repository, for a person to review. The proof pack lists the loaded skills and the proposal.
- The sandbox provider `e2b`, with one template per image digest and size, egress at the E2B proxy, and a warm snapshot per repository.
- The `run_stage` table records the start and the end of each stage of a run. Each agent session records its model time and its tool time.
- The optional repository command `warm.command` runs only when Factoree takes a warm snapshot, so the snapshot holds warm build caches.
- A build-ahead builds a new warm snapshot when the bootstrap key of a repository changes, when the product allow list changes, or when the sandbox image or size changes, before a run needs it.

### Changed

- The reviewer runs in its own check sprite at the same time as user validation, after verification passes. It no longer receives the user validation evidence. One repair gets the findings of both.
- The bootstrap key (the bootstrap command, the warm command and the allow list) replaces the configuration SHA as the key of a warm snapshot. The first run of each repository after the upgrade starts cold once.
- The implementer prompt is `implementer/8`. When a run lists only the first 50 skills, the prompt names the directories of the others.

## [0.1.0] - 2026-11-01

The first release. Another person can install Factoree from released artefacts and run it with no checkout.

### Added

- A Linear issue delegated to Factoree starts one run: one Temporal workflow that freezes a context contract and a validation contract, runs the implementer in a work sprite, and verifies, validates and reviews each attempt in a fresh check sprite.
- A refiner agent proposes criteria and checks as data before the contracts freeze. Factoree takes a determined proposal without a question and asks the human the rest in Linear.
- Factoree publishes the verified patch as a GitHub pull request only when its SHA-256 hash reproduces, and posts a proof pack with visual evidence to Linear.
- Autonomy levels L0 to L3 per product, with risk caps per Linear label.
- Multi-repository tenancy: a tenant is a Linear workspace, a product maps to a Linear team, and a repository registers itself with `.factoree/config.yaml` through the GitHub App.
- Sandbox providers: Kiln, with a warm snapshot per repository, Fly Sprites and a local process sandbox for development.
- Each agent session records its tokens, cost, turns and longest turn. The admin API returns the sessions, and the proof pack shows the totals.
- An agent session that writes no output for the product's silence limit is hung. Factoree stops it and tries once more. A second hang in the same step fails the run with `AGENT_HUNG`.
- When the plan rules reject the user validator's Validation Plan, Factoree resumes the validator session once with every rejection reason and asks for the full corrected plan. Without a resumable session it starts one fresh validator session with the same message. A second rejection ends the run `VALIDATION_BLOCKED` with both reasons. The correction does not use the repair budget, and the proof pack names the attempt whose first plan was rejected.
- Setup in the web UI at `/setup`, guarded by a one-time setup token that the API logs at start: the GitHub App from a manifest, the Linear OAuth app and its install, the GitHub App install, the sandbox provider, and the first product.
- Setup takes over a Linear installation that the database already holds, because Linear does not install the app again in a workspace that has it. The stored token must still work, and the GitHub installations of another App are unbound.
- Sign-in with Linear through better-auth. Only members of a set-up Linear workspace get in, and a Linear workspace admin is a Factoree admin.
- API keys per person replace `ADMIN_API_TOKEN`. A script sends a key as `Authorization: Bearer`. Every admin API call records the user or the key.
- A web UI in `ui/`, served by the API from the same origin: install settings, workspaces, products with model, effort per role, silence limit, policy, secrets, retention and concurrency, and API keys.
- The OpenAPI document of the API in `api/openapi.json` and at `GET /api/openapi.json`. `checks/gen-check.sh` fails when the document or the UI client is stale.
- `maxConcurrentRuns` per product, 2 by default. A run over the limit waits in the new run state `QUEUED` before `PREPARING`, and the queue starts in delegation order. The Linear issue shows `Queued: N runs ahead.` and a new line only when the position changes. A stopped run leaves the queue. A wait in the queue does not spend the run budget.
- The install setting `sandboxMaxLive`. Before a sandbox create, Factoree counts its live sandboxes of the provider, retained ones included. At the limit it deletes its oldest retained sandbox. With none retained, the run waits for a slot until its budget ends, and does not fail. Concurrent creates on any worker never pass the limit.
- One image, `ghcr.io/alternayte/factoree`, with the commands `api`, `worker`, `migrate` and `--version`. The image pins the digest of the matching sandbox image, `ghcr.io/alternayte/factoree-sandbox`.
- `GET /version` returns the version, the commit and the build date. The worker logs them at start.
- `deploy/compose/compose.yml` starts PostgreSQL, Temporal on the same PostgreSQL, a one-time migration, the API and the worker from the released images.
- The Helm chart `oci://ghcr.io/alternayte/charts/factoree` deploys the API, the worker and a migration Job against an external PostgreSQL and an external Temporal.
- `examples/` holds a `.factoree/config.yaml` for a Node web app and for a Go service.
- The product page shows what an empty model or effort means, warns when the product sets no model, and lists the model and effort of the last agent sessions from `GET /admin/products/:id/agent-sessions`. The proof pack warns when opencode chose its own model and the product holds no runner credential.
- Help popovers explain the autonomy levels L0 to L4, risk caps and allowed domains on the product page and in setup. Each autonomy option shows its one-line description.
- A Context sources section on the product page lists, adds, tests and deletes MCP servers and Backstage catalogs, with the time of the last read. `POST /admin/products/:id/context-sources/test` calls the discover tool before a save. The context source routes are in the OpenAPI document.
- The implementer prompt names the verify commands that Factoree runs after the implementer finishes, and says that a failed check returns as repair findings. It never names the preview command, so the implementer does not run a production build in the work sprite. When the work sprite holds agent-browser, the prompt says so, and a browser check is optional.
- The user validator prompt states that the verify commands already passed, that Factoree runs the Validation Plan, and that the preview may still be building. The validator writes the plan from the source and does not start the app or run the checks again.
- The install settings hold the vCPUs and the memory of each Kiln sandbox, 4 vCPUs and 4096 MB by default. The Kiln template name holds the image digest and the size, so a size change builds a new template, and each repository starts cold once.
- `checks/migrations.sh` fails when a migration of the latest release changes or disappears. `scripts/upgrade-test.sh` migrates a database of the previous release to the working tree.

### Changed

- The environment holds infrastructure only, and every name has the `FACTOREE_` prefix. Rename these variables:

  | Before | 0.1.0 |
  |---|---|
  | `DATABASE_URL` | `FACTOREE_DATABASE_URL` |
  | `FACTOREE_SECRET_KEY` | `FACTOREE_MASTER_KEY` |
  | `TEMPORAL_ADDRESS` | `FACTOREE_TEMPORAL_ADDRESS` |
  | `TEMPORAL_NAMESPACE` | `FACTOREE_TEMPORAL_NAMESPACE` |
  | `TEMPORAL_TASK_QUEUE` | `FACTOREE_TEMPORAL_TASK_QUEUE` |
  | `TEMPORAL_API_KEY` | `FACTOREE_TEMPORAL_API_KEY` |
  | `PORT` | `FACTOREE_PORT` |
  | `LOG_LEVEL` | `FACTOREE_LOG_LEVEL` |
  | `SANDBOX_LOCAL_ROOT` | `FACTOREE_SANDBOX_LOCAL_ROOT` |
  | `EVIDENCE_STORAGE` | `FACTOREE_EVIDENCE_STORAGE` |
  | `EVIDENCE_LOCAL_ROOT` | `FACTOREE_EVIDENCE_LOCAL_ROOT` |

  `FACTOREE_PUBLIC_URL` is new and required. `FACTOREE_UNSAFE_LOCAL_SANDBOX` keeps its name.
- These settings moved from the environment to the install settings in the database. Setup stores them, and Settings, Install changes them. No environment fallback exists:
  `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_BASE_URL`, `GITHUB_API_BASE_URL`, `LINEAR_CLIENT_ID`, `LINEAR_CLIENT_SECRET`, `LINEAR_WEBHOOK_SECRET`, `SANDBOX_ADAPTER`, `SPRITES_TOKEN`, `SPRITES_BASE_URL`, `KILN_URL`, `KILN_API_KEY`, `KILN_IMAGE` (now an override of the image the release pins), `KILN_REGISTRY_USERNAME`, `KILN_REGISTRY_TOKEN`, `FACTOREE_GIT_AUTHOR_NAME` and `FACTOREE_GIT_AUTHOR_EMAIL`.
- These settings moved from the environment to each product: `OPENCODE_MODEL` (the model), `OPENCODE_VARIANT_IMPLEMENTER`, `OPENCODE_VARIANT_REFINER`, `OPENCODE_VARIANT_VALIDATOR` and `OPENCODE_VARIANT_REVIEWER` (the effort per role), and `AGENT_SILENCE_MINUTES` (the silence limit). The product also holds the sandbox retention and `maxConcurrentRuns`.
- Factoree encrypts every stored credential with `FACTOREE_MASTER_KEY`. Setup takes the values again, and nothing imports the old environment values.

### Removed

- `ADMIN_API_TOKEN`. Use an API key.
- `OPENCODE_VARIANT`. Set the effort of each role on the product.
- The `SETUP_*` variables, `just bootstrap` and `tools/local/linear-auth.mjs`. Setup in the web UI does their work.

[Unreleased]: https://github.com/alternayte/factoree/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/alternayte/factoree/releases/tag/v0.1.0
