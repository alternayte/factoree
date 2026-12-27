# QA sweep

Amends `docs/factoree-sdd.md` §4, §28, §53, §58, §59 and §61, `docs/specs/error-watch.md` (the fix runs the same check), `docs/specs/retro-agent.md` (a second reader of the product goal), `docs/specs/autonomy-levels.md` (one more risk cap), `docs/specs/model-picker.md` (three role rows), `docs/specs/sandbox-provider-spillover.md` (one more kind of background work) and `docs/specs/factory-floor.md`. Replaces GitHub issue 127.

## What it does
On a schedule, agents use the running product and look for defects that no ticket names. Factoree repeats each finding itself in new sandboxes. When the app breaks each time, Factoree creates a Linear issue and starts the fix. A person decides on every other finding on the QA page. An operator turns sweeps on, and the rest needs no setup.

## Decisions

### Sweep
- A QA sweep is its own scheduled workflow per product. The schedule is Off, Daily or Weekly, off by default, with "Run now" and overlap `SKIP`. — It costs money, so an operator turns it on.
- A sweep covers each accepted repository of the product that has a preview. The operator can leave one out. The page names each repository that Factoree cannot sweep, with the reason. — A product can hold repositories that have nothing to do with each other.
- Each repository runs alone at the head of its default branch, with its seeded services and its fakes. — The fix run of one repository runs under the same conditions.
- The services get the test secrets that a run gives them. The agent sessions get none. — An app that needs a test key must start, and an agent does not need the key.
- A sweep has a cost cap, default 10 USD, which all repositories of the product share. The cost counts toward the monthly budget. At the cap no new session starts, and Factoree still repeats the findings it has. — A replay uses no model.
- At most 3 explorers run at once, each in its own sandbox. A sweep is background work: it waits while a run needs a sandbox, and a run can take its sandbox. A session starts at most twice. — Real work never waits.

### Areas
- An area is one part of one repository, such as sign-in, with its routes and its source paths. — Unrelated repositories share no areas.
- The mapper is a fresh agent role that reads the code, the README, the docs and the product goal. It lists the areas and ranks them by how much a user depends on them. It runs again only when the repository has a new commit, and it gets its last list. — No person writes a test plan, and an area keeps its name.
- Factoree drops an area whose source paths do not exist. — An agent claim is never evidence.
- The repositories take turns. Inside a repository, the order is: areas never explored by rank, areas whose files changed, then areas not explored for longest. — Ranks of two repositories do not compare.
- One explorer in three takes the area of the product that waited longest. — New and changed areas must not block the others.
- An area is explored once per commit of its repository. A sweep with no such area starts no session. — The same code has the same defects.

### Explore
- The explorer is a fresh agent role that gets one area, the product goal and the docs, and no source code. Its action policy allows the browser tool and HTTP requests to the preview only. — An agent that reads the code accepts it as correct.
- Factoree starts the preview and signs in the accounts before the session. — Each explorer starts from the same state.
- A finding is a `fault`, an `expectation` or a `look`, with a reproduction. A `look` needs only a screenshot. — Only a check that Factoree runs is evidence.
- A reproduction is one entry of the validation plan and never a test file. The browser steps gain `press` and `select`. — The explorer sees no code, and Factoree knows how to judge an entry.
- An `expectation` cites the product goal, a doc of the repository or a Linear issue. Factoree drops one with no source that it can read. — The opinion of an agent is no requirement.

### Prove
- The browser driver records page errors, responses of 500 or more, and a crash of the preview as typed signals. Only a reproduction of a fault fails on them when each step passes. — Today a page can break while each step passes, and the checks of a run must keep their results.
- Factoree runs each reproduction 3 times, each in a new sandbox at the same commit. — One failure can be chance.
- A finding is proven when all 3 runs fail with the same signature: the signal or failed step, its route, and its message without numbers. — A check that fails for another reason proves nothing.
- A proven `expectation` becomes a `fault` when all 3 runs share a response of 500 or more from the preview. It keeps its source. — The app broke, also when a doc describes the page.
- A finding that fails 1 or 2 times, or with different signatures, is `flaky`. One that never fails is `not reproduced`. Neither gets an issue from Factoree. — A fix cannot be proven against it.
- The refuter is a fresh agent role that sees the code, the finding and the evidence, but no transcript of the explorer. It answers `real`, `not a bug` or `unsure`, with cited lines. Its default model comes from another family when the product has a key for one. — A second model finds errors that the first one repeats.
- A finding with the repository, kind and signature of an open finding or open issue counts there and makes no new one. — An agent writes a different title each time.

### Issue and fix
- Factoree creates and delegates the issue of a proven `fault` when the refuter answers `real`. Each other finding waits on the QA page for "Create issue" or "Dismiss". — The app broke, so no judgement is needed.
- "Create issue" delegates a proven `expectation`. It never delegates a `look`, a `flaky` finding or one that was not reproduced. — A run needs a check that fails first.
- A product has its own daily issue cap for sweeps, default 5. A finding over the cap waits for the next day. — The first sweep must not start a storm of runs.
- The issue names its repository and gets the label `qa-sweep`. The first sweep adds the risk cap L3 for that label, and an operator can change it. — No person approved the ticket, so a person merges by default.
- The reproduction freezes as a criterion with `onBase: "fails"`. The fix run runs that exact entry, and the validator changes only a selector in the selector re-check. A reproduction of error watch gets the same rule. — Today the validator writes its own check, which can pass while the defect stays.

### Page
- The QA page lists each sweep with its commits, cost, explored areas and findings, and each area with its last exploration. It counts the findings that were fixed, dismissed, flaky and not reproduced. — The operator sees whether a sweep is worth its cost.
- "Dismiss" takes a reason: not a bug, will not fix, or duplicate. A dismissed finding does not return with the same signature. — One decision is enough.
- The factory floor shows each explorer on the line of its product. — Work that costs money is visible.

## Out
- A deployed environment such as staging, and defects between two repositories.
- A test plan or a list of areas that a person writes.
- Load, performance and security tests, and image comparison.
- A sweep of a pull request before its merge.

## How I know it works
- "Run now" on a product with two unrelated repositories explores areas of both, and each issue names one repository.
- A planted 500 on a settings save gets one delegated issue with 3 failed replays. The proof pack shows the same entry failing on the base and passing on the change.
- A planted page error that leaves every step passing becomes a `fault`.
- A planted fault that appears in 1 of 3 replays shows as `flaky` and gets no issue.
- An `expectation` with no source does not appear, and one that cites a doc waits for a person.
- With a cap that pays for one area, three sweeps after new commits explore three different areas.
- A second scheduled sweep with no new commit and every area explored starts no session.
- A repository with no preview shows its reason on the QA page.
- A run that starts during a sweep gets its sandbox.
- With the daily issue cap at 1, a second fault waits, and its issue appears the next day.
- On an L4 product, the pull request of a sweep fix opens with auto-merge off.
- A sweep after a dismissal does not show the same finding again.
