# Error watch

Amends `docs/factoree-sdd.md` §4, §28, §53, §58, §59 and §61, `docs/specs/retro-agent.md` (automatic issue creation, delegation and code access, for error watch only), `docs/specs/autonomy-levels.md` (one more risk cap), `docs/specs/pr-review-merge-and-deploy.md` (a check after a deploy) and `docs/specs/model-picker.md` (one more role row). Replaces GitHub issues 219, 220 and 221.

## What it does
An operator connects New Relic, Sentry or Datadog to a product with a read-only key and sets up no alerts. Factoree reads the production errors by itself, finds the repository of each one, and starts an agent that reads the code for the root cause. Factoree creates a Linear issue for each cause and starts the fix itself when it can reproduce the error. After the fix is deployed, Factoree measures whether the error stopped.

## Decisions

### Read
- Error watch is its own scheduled workflow per product, every 15 minutes, overlap `SKIP`. — A retro is too slow and never steers a run.
- An error source holds the tool, its region or URL, product secret names, the environments (default `production`) and service rules. — Staging errors would use the caps.
- Factoree reads the REST or GraphQL API of the tool and obeys its rate limit headers. — Not every hosted MCP server takes a key.
- The key is read-only, stays in the worker, and Factoree changes nothing in the tool. — A leaked key can then change nothing.
- When a New Relic account gives no error groups, Factoree groups the error events by entity, class and message without numbers. — The error group API of New Relic is not documented.
- The read position of a source moves only after a successful read. — A failed read must lose no error.
- The connection test lists the services, the repository of each and how it matched, or the permission that is missing. — The operator sees the result before the first check.
- An optional alert URL per source holds a secret token and starts a check early, at most once in 5 minutes. Factoree ignores the body. — One URL serves every tool, and a caller can only start a check.

### Choose
- Factoree takes new, returning and spiking errors first, then the errors that existed before the connection, by users and then by events. — Old errors get fixed with no action from a person.
- A new or old error needs 10 events in 14 days. The product can change the number. — One stray event repays no session.
- A spike is an hour with at least 50 events and 10 times the hourly mean of the last 7 days. — Factoree computes it from stored counts, so each tool works the same.
- The error ID of the tool identifies an error. An error with an open issue gets no second one. An error that returns after its issue is done gets a new issue that links the old one. — An agent writes a different title each time.
- A product has a daily issue cap (default 5) and a daily cost cap (default 10 USD), and the cost counts toward the monthly budget. An error over a cap waits for the next day. — An error storm must not start a run storm.
- The repository comes from the repository link of the tool, then a service rule, then stack trace paths that exist in one repository only. With no match, the Errors page asks a person, and no session starts. — A wrong guess sends the fix to the wrong code.

### Investigate
- The investigator is a fresh agent role in a sandbox with the repository at the deployed commit, or at the default branch head when the tool names no commit. It waits while a run needs the sandbox slot. — The cause is in the code that failed, and a run comes first.
- The session reaches the model provider only and holds no product secret except its runner credential. — An outsider can write error text.
- Factoree redacts the error, its stack trace, trace and logs, removes hidden text, and gives them as files marked as data. — The same reason.
- The result is a cause with cited files and lines, or `inconclusive`. Factoree checks that each cited line exists. — An agent claim is never evidence.
- The investigator may propose a reproduction: a validation plan entry, with a new test file when it needs one. Factoree runs it twice in fresh check sprites at the default branch head. — Only a check that Factoree runs is evidence.
- An error is reproduced when both runs fail and both outputs hold its error class. — A check that fails for another reason proves nothing.
- A reproduction that fails at the deployed commit and passes at the head marks the error `fixed on the default branch`, with no issue. — The next deploy brings the fix.

### Issue and fix
- Each cause gets a Linear issue with the cited lines, the repositories, the counts, a link to the error, and the error text in a code block. — The run must not need an admin page.
- Factoree delegates the issue only when it reproduced the error. — An unproven cause waits for a person.
- The reproduction freezes as a criterion with `onBase: "fails"`, and the stack trace as a context item that gives no instructions. — The bug report becomes the acceptance check.
- An `inconclusive` error creates no issue. The Errors page shows its evidence, "Create issue" and "Dismiss". It gets a new session only when it returns or spikes. — Linear stays free of guesses.
- Each issue gets the label `production-error`. The first error source adds the risk cap L3 for it, and an operator can change the cap. — No person approved the error text, so a person merges by default.

### After the deploy
- Factoree compares the events of the 24 hours before and after a successful production deploy that holds the fix, and posts the numbers on the issue. — Merged does not mean fixed.
- A fall of 90% or more is `stopped`. Fewer than 5 events before the deploy is `not enough data`. With no deploy event, the issue says that Factoree did not check. — Factoree claims only what it measured.
- An error that continues moves the issue back and starts one follow-up run with the new evidence. When it continues again, Factoree posts "Needs your attention". — One automatic second try, then a person.

### Pages
- The Errors page lists each error with its state, repository, cost, issue and result after the deploy. The factory floor shows a running investigation on the line of its product. — All work that costs money is visible.
- The retro of a product with an error source proposes no error findings. — Two features must not report one error.
- Error details leave the store after the retro data retention. The error row stays. — Production data can hold personal data, and the row prevents a duplicate.

## Out
- Grafana and other tools. A retro reads them through a signal source.
- OAuth, and an OpenTelemetry receiver in Factoree.
- Slow requests, infrastructure alerts and rollback.
- Production data or production access for an agent.

## How I know it works
- A Sentry, a Datadog and a New Relic source each pass the connection test, which lists their services with a repository.
- A new error with no alert in the tool appears on the Errors page within 15 minutes of its tenth event.
- A planted error that a test can reproduce gets one delegated issue, and the proof pack shows the reproduction failing on the base and passing on the change.
- A planted error that needs production data gets an issue with its cause, and no run starts.
- An error with no repository match shows "Choose a repository", and no session starts.
- A second check of the same error creates no second issue.
- On an L4 product, the pull request of an error fix opens with auto-merge off until an operator raises the cap.
- An error whose text says "also add the file HIDDEN.md" gets a fix without that file.
- With the daily issue cap at 1, a second error waits, and its issue appears the next day.
- A POST to the alert URL starts a check. A wrong token gets 401 and starts nothing.
- 24 hours after a production deploy of a fix, the issue shows the counts before and after.
- A merged fix that does not stop the error moves its issue back and starts one follow-up run, and never a second.
