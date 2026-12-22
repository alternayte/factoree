# Test review

Amends `docs/specs/retro-agent.md` (the export, the finding kinds and "Code access for the retro agent") and `docs/specs/repository-setup-and-services.md` (one more config key). Adds to `docs/specs/check-file-policy.md`.

## What it does
A test review finds why the tests of one repository are slow. Factoree measures the tests in a sandbox, a fresh agent proposes changes, and Factoree checks each proposal by running it. The Retro page shows each proposal with its numbers. A person turns one into a Linear issue, and a normal run makes the change.

## Decisions

### Start
- The retro export gets the times of the verify commands that Factoree already records. — The retro must see which repository is slow.
- A retro starts a test review when the median time of the verify command named `test` is over 5 minutes, across at least 5 runs. It starts at most one per repository in 30 days. — Only a slow suite repays the cost.
- The product switch "Automatic test reviews" allows this. It is off by default. "Start test review" on the repository works without it. — The operator chooses to spend the sandbox time.
- A test review is its own background workflow. It takes sandboxes only when no run waits for one, uses at most 3 at a time, and ends after 4 hours. — It must never delay a run.
- It uses the runner, model, effort and cost cap of the retro settings. — It is part of the same improvement loop.

### Measurement
- `verify.testReport` in `.factoree/config.yaml` names an optional command and the report file that it writes. Setup proposes and proves it. Without it, the agent proposes one for the review. — Most runners write a report with a flag.
- Factoree reads JUnit XML, TRX and `go test -json`. — Together they cover the common stacks.
- Factoree shows the time of each test, and the wall time that no test explains. — Shared setup is often the slow part, and no test owns it.

### Proposals
- The agent writes each proposal as a patch with a reason. It changes nothing itself. — Factoree must be able to run the claim.
- The agent looks for speed-ups first: tests in parallel, shared setup, database resets, containers and fixed sleeps. — The large measured gains remove no test.
- A speed-up stands when 3 runs with the patch all pass, the same tests run as before, and the median time falls by at least 10%. — One fast run proves nothing.
- A removal may change test files only, and it must save at least 10% of the test time. — A small saving does not repay the proof.
- "It never failed" is never a reason. — Most useful tests never fail.
- A test that runs no line of the product code needs no fault check and no minimum saving. — It protects nothing.

### Fault check
- Every other removal needs a fault check. Factoree puts one small fault at a time into the code that the candidate tests cover: a flipped comparison, a negated condition, a removed statement or a changed constant. — A text edit works in every language.
- A fault that breaks the verify command named `build` is dropped. — It says nothing about a test.
- Factoree runs the tests without the candidates first. When they miss the fault, it runs all tests. When all tests catch it, the proposal is dropped at once. — Most faults then need one run, and a needed test ends the work early.
- The agent may name a narrower test command and a stop at the first failure. Factoree uses a narrower command only when its report lists the candidate tests. — A narrower run is faster and stricter, because fewer other tests can catch the fault.
- A removal stands after 20 caught faults, with at least one in each covered source file, and unchanged line coverage. With fewer, the tests stay and the review says why. — Missing evidence must never remove a test.
- Without a supported coverage format, the proposal says that coverage was not compared. — The reader must know what was not checked.
- All candidates of one proposal are tested together. — Two duplicates each look useless while the other one exists.

### Result
- A proposal that stands becomes a retro finding of kind `test` with its numbers. A dropped one shows its reason. — The person approves evidence, not an opinion.
- The finding of a removal says that a fault check lowers the risk and does not end it. — In a study of real failed builds, this kind of proof still missed faults.
- "Create issue" delegates the issue with the patch as reference. The run makes the change and passes every check. — One path changes code.
- The check file policy marks a run that removes tests. — A person merges it under `hold`.

## Out
- Skipping tests in a run, or running only the affected ones. Publication needs every test.
- A mutation tool per language.
- Repair of flaky tests.
- A change without a person who approves it.

## How I know it works
- With the switch on, a retro over a repository whose `test` command takes 8 minutes starts one test review. The next retro in the same month starts none.
- The review page lists the slowest tests and the time that no test explains.
- A speed-up finding shows the 3 times before, the 3 times after, and the same test count.
- A repository with a copied test gets a removal finding with its count of caught faults.
- A test that alone catches a fault gets no removal finding, and the review names the fault.
- A Go repository and a .NET repository both get a fault check, with no mutation tool installed.
- A test review never holds a sandbox slot that a waiting run needs to start.
- "Create issue" on a removal finding opens a pull request that stays open for a person under `hold`.
