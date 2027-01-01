# Proof without a page

Amends `docs/factoree-sdd.md` §15, §24, §36 and §38, `docs/specs/refiner-agent.md`, `docs/specs/check-isolation.md`, `docs/specs/check-faults.md`, `docs/specs/proof-pack-and-visual-evidence.md`, `docs/specs/by-eye-criteria-and-selector-recheck.md` and `docs/specs/repository-setup-and-services.md`. Issue #139.

## What it does
After the last attempt passes, Factoree runs the same validation plan once more in a base sprite at the base SHA, with no agent. The refiner froze for each criterion whether its check must fail or pass there. The proof pack labels each check `Proven`, `Holds`, `Not proven` or `Base did not run`. A command entry can match its output, poll and run setup commands. A repository names probes that read its state, and an optional coverage command shows the share of added lines that the tests ran.

## Decisions

### Base run
- The refiner gives each criterion `onBase: "fails"` or `onBase: "passes"`, and it freezes in the validation contract with a new refiner prompt version. `onBase` is what the check gives on the base commit, which the refiner reads in the code — not what the ticket calls the defect. When the base already holds the required behaviour, the criterion freezes with `onBase: "passes"` as a regression test, and never with `fails`.
- A frozen `test` assertion holds its test path as the field `testPath`, not only in its statement — the base sprite needs the path as data.
- The base run happens once, after the last attempt passes verification, user validation and review. It runs the validation plan of that attempt as stored, with no agent and no model call — a failed attempt needs no base run, and bring-current already replays a stored plan this way.
- Factoree destroys the reviewer's check sprite before the base sprite starts — the held slot covers three sandboxes, and the validator's check sprite must live until publication.
- The base sprite forks from the warm snapshot at the base SHA. It starts the services, the seed and the preview, and signs in the accounts, as a check sprite does — both results stand on the same ground.
- The base sprite takes its probes from the `.factoree/config.yaml` of the check sprite, and every other block from the base — one measuring tool reads both sides, and a patch that changes a probe is already check-defining.
- The base sprite holds the base plus the patch's version of each path that a frozen `testPath` names, and no other file of the patch — the test then runs against the old code, which is fail-to-pass as SWE-bench defines it.
- When the patch changes only those files, a `command` entry with `onBase: "fails"` that passes there runs again with the base version of them. A fail there gives `fails on base`. — The base sprite then equals the change, and no check could fail in it.
- The outcomes per entry are `fails on base`, `passes on base`, `did not build on base` and `base did not run` — a compile error is a weaker fact than a failed assertion, and the reader must see which one it was.
- A `test` entry that fails on base is `did not build on base` when the repository has a verify command named `build` and that command fails in the base sprite. With no `build` command, the outcome is `fails on base` and the line says "build not checked" — Factoree never parses the error format of a language.
- When `build` fails in the base sprite, Factoree runs each failed `test` entry with `onBase: "passes"` again without the test files of the patch. A pass there gives `passes on base`. An entry whose own test file is one of those files does not run again — a new test file that needs the change stops the build of every test, and that says nothing about a check of the old behaviour. An entry without its own test file could run no test and pass.
- The setup run writes the `build` command so that it compiles the test code: `tsc --noEmit`, `go vet ./...`, `dotnet build`, `cargo test --no-run` or `mvn test-compile` — a build that skips test files cannot tell a missing symbol from a failed assertion.
- A base sprite whose services, seed or preview do not start gives `base did not run` for every entry. The run then ends as it would have without the base run — a broken base must not look like a failing check.
- The base run counts toward the run deadline. A base run that the deadline stops gives `base did not run` for every entry — a slow stack must never fail a run.
- The base run time is a `run_stage` row named `base_run`. The product setting `baseRun` turns it off, and it is on by default — a repository whose stack takes minutes to start may not want it.
- The base SHA of a PR follow-up run is the verified base of its pull request — the pull request merges its whole diff against that base.
- The refiner of a PR follow-up run reads files that already hold the change of the pull request, so its prompt says that `onBase` is about the base commit and how to read it — without that, it predicts `passes` for what the pull request itself repaired.
- A contract from before this change has no `onBase`. Its base outcomes show and judge nothing — old runs and replays stay valid.
- The reproduction of a QA finding (issue #127) is a criterion with `onBase: "fails"` — one mechanism serves both.

### Not proven
- An entry is `Not proven` when its base outcome differs from its frozen `onBase`. `did not build on base` matches `fails` and differs from `passes` — a test that cannot compile without the change still depends on it.
- Each `Not proven` entry gets one more validator round per run, as the selector re-check does. The validator gets the statement, the entry, its result on the change and its result on base — one bounded round gives the plan one chance to be sharper.
- The round may rewrite only the `Not proven` entries. It keeps each `assertionId` and may change any other field of that entry, to a kind that the frozen method allows. Factoree compares the plan with the stored one and rejects a change to any other entry — a round must not touch a check that already proved its criterion.
- Factoree runs each rewritten entry in the validator's check sprite, then in a new base sprite. A fail on the change is a real failure and starts a repair. The round spends no repair budget — the same rule as the selector re-check.
- After the round, Factoree compares the files of the check sprite with the files before the round. When a file differs, Factoree puts it back and rejects the round, so the entry stays `Not proven` — publication reads the patch from this check sprite, and a check that changed the change did not check it.
- An entry that is still `Not proven` makes the pull request a draft at every autonomy level, and L4 does not merge — a change that no check depends on needs a human.
- An entry that still passes on base with `onBase: "fails"` reads "this already held before the change" — that is the useful fact for a ticket that was already done.

### Command entries
- A command entry gets `expectOutputContains`, `poll` and `setup`, with the meaning they have on an http entry. `setup` holds up to 4 commands, each `{ "command": "<shell>" }`, that run once in order and must exit 0 — one shape serves every kind.
- The evidence of an entry holds the redacted text of each setup command — a setup command can change what the check reads, so the reader must see it.
- The check passes only when the exit code equals `expectExitCode` and the output, stdout and stderr together, contains `expectOutputContains` — a tool that prints an error and exits 0 no longer passes.
- `poll` runs the check command again until both match or the timeout ends, at most 120 seconds and at least 1 second apart — the limits of an http poll.
- A plan of an older run still parses, and an entry without the new fields behaves as now — a bring-current check replays the stored plan.

### Probes
- `probes` in `.factoree/config.yaml` maps a name to `run`, a shell command that reads `$FACTOREE_PROBE_INPUT`, and a `description` — the repository owns how its state is read, and the validator stops guessing it.
- A `probe` plan entry holds the probe name, `input`, `expectOutputContains`, `poll`, and up to 4 `setup` steps, each an http request or a command. It runs as a command entry with `expectExitCode: 0` — trigger, wait, observe, on one mechanism.
- A `probe` entry serves a criterion with the method `command` or `test` — both already map to a command entry.
- A probe runs in the check sprite as `agent`. The setup run writes `docker compose exec -T <service>` so that the read tool of the service image runs — the sandbox image adds no `psql`, `redis-cli`, `rabbitmqadmin` or `kcat`.
- The setup run writes a probe for each database, cache or broker in the compose file, and proves each one with a trivial input. A probe that fails its proof is left out and named in the setup report — the config is tested data.
- The validator prompt lists each probe with its description. The proof pack line of a probe entry shows the probe, the input and the matched output — a reader sees what was observed, not a shell line.
- A probe should only read. Nothing enforces it — the sandbox database is local and dies with the sprite.

### Coverage
- `verify.coverage` is optional, beside `verify.commands`, as `{ run, report }`: a shell command and the repository path of the report it writes — every stack has a coverage tool, and the path tells Factoree where to read.
- Factoree runs it once, in the validator's check sprite of the last passed attempt, after review — the number describes the published patch and costs one test pass.
- Factoree reads four formats and detects each from the file content: lcov (`SF:` records), Cobertura XML (a `coverage` root with `line-rate`), Go coverprofile (a first line `mode: set|count|atomic`) and JaCoCo XML (a `report` root with `sourcefile` elements). No converter runs — these cover c8, Istanbul, Vitest, Jest, coverage.py, cargo-llvm-cov, coverlet, `go test -coverprofile` and JaCoCo.
- Factoree maps a report path to a repository path by the longest suffix match. No match or a tie leaves the file out — Go and JaCoCo name packages, not repository paths.
- The share is added lines that the report marks as run, over added lines that the report marks as executable. The proof pack shows "Coverage of added lines: 34 of 40 (85%)" and names each changed source file that the report does not hold — a line that ran is not a line that was checked, so the number gates nothing.
- Another format shows "coverage format not supported". A command that fails or writes no report shows "coverage did not run" — neither blocks the run.
- The setup run proposes the coverage command for each stack it detects and proves that it writes a report in a supported format — the operator does not write it by hand.

### Labels
- Each line under "Checks" starts with `Proven` (the base outcome matches `onBase: "fails"`, and the entry passes on the change), `Holds` (`onBase: "passes"`, and the entry passes on both), `Not proven` (the base outcome differs from `onBase`) or `Base did not run` — the reader sees the kind of proof per check.
- A probe or http line shows both sides, such as "500 on base, 200 on the change". `proof-pack.json` holds the base outcome and the base evidence of each assertion — §38 records the base request and response as it records the change.
- "Needs your attention" lists every `Not proven` criterion first, with its reason — the item that needs a human must not sit at the bottom.
- A by-eye criterion and a manual item keep their own sections — the eye rule does not change.

## Out
- Proof of performance, load and resource use.
- Infrastructure code and deployment config.
- Anything that needs production data or a real third-party account.
- Races and timing faults.
- A base run for a change set. Its proof pack says "base run not available for a change set".
- A base run on a failed attempt, in a bring-current update, or in a failed-run draft.
- A probe kind per technology in Factoree's code.
- A coverage gate, and coverage of files the patch does not change.
- Reverting one file at a time, and mutation testing.

## How I know it works
- A FAC ticket that fixes a wrong status code gives an http entry that reads `Proven`, with 500 on base and 200 on the change.
- A ticket for a queue consumer in a seeded compose repository gives a probe entry that publishes a message, polls `db` and reads `Proven`.
- A seeded implementer test that asserts nothing gives `Not proven`, one more validator round in the run events, and a draft pull request with the criterion first under "Needs your attention". An L4 run with it does not merge.
- A criterion frozen with `onBase: "passes"` that passes on both reads `Holds`.
- A ticket whose behaviour already exists on the base reads `Holds`, because its criterion freezes with `onBase: "passes"`.
- A Go fixture and a .NET fixture whose new test calls a function the patch adds read `did not build on base` and `Proven`.
- A .NET ticket whose new test file calls a function the patch adds, with a criterion `onBase: "passes"` on an older test file, reads `Holds` for that criterion and starts no `Not proven` round.
- A base whose preview does not start gives `Base did not run` for every entry, and the run ends READY_FOR_HUMAN as before.
- A command that prints `ERROR` and exits 0, with `expectOutputContains: "OK"`, fails.
- A unit test in a real repository rewrites a `Not proven` entry with a setup command that deletes a file of the patch. The round is rejected, the file is back, and the evidence holds the command.
- A setup run on a repository with PostgreSQL in its compose file proposes a `db` probe and a coverage command, and proves both.
- Unit tests parse one lcov, Cobertura, Go coverprofile and JaCoCo fixture each to the same added-line share, and a Clover file gives "coverage format not supported".
- A run from a contract with no `onBase` shows the base outcomes and no label.
- `SELECT stage FROM run_stage` shows `base_run` once for a run with one repair.
- `just verify` passes.
