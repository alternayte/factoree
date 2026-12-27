# Outside failures

Amends `docs/specs/pr-feedback-loop.md`: its decision that a failed check on the head is a defect that the PR follow-up run repairs.

## What it does
A CI check of a pull request can fail for a reason that no change of the repository repairs, such as a full preview host or a network fault. The refiner of the PR follow-up run names such a check and quotes the line of its output that states the cause. Factoree checks the quote. When nothing else needs a change, the run pushes no commit, and Factoree says on the pull request and in Linear which check failed, with the quoted line. A person then removes the cause and runs the check again.

## Decisions
- The refiner names the check and the quote as data, and Factoree takes it only when the output that the run received holds the quote. — An agent claim is never evidence, and a quote is something Factoree can check.
- A quote shorter than 10 characters, or one that says only that the process ended with an exit code, counts as no quote. — Each failed job holds that line, so it names no cause.
- A check with no accepted quote stays a defect to repair, as before. — A failed test must never leave through this door.
- A run whose failed checks are all outside failures, with no finding, human decision, base update or failed deploy to act on, ends `ANSWERED` before the implementer starts. — It saves the costly sessions, and no code changes for a fault that no code repairs.
- A run that has other work goes on, repairs nothing for the outside failure, and lists it as a decision. — One verified commit still answers every reviewer of the head.
- Factoree posts one comment on the pull request and one response in the agent session. Each names the check, the quoted line, and what a person does next. — The pull request and Linear are where a person looks.
- Factoree acts on the same failed check run of the same head once. A new run of the check that fails is a new check run, so it starts a new PR follow-up run. — Without this, the next review event would start the same run again.
- A run that ends this way counts toward the limit of automatic follow-ups. — It ran a paid session, and a check that fails for ever must not loop.
- The refiner does not report the host of an outside failure as a missing host. — The allow list of the sandbox has no effect on the CI of the repository.
- The check stays red, and at L4 the pull request does not merge. — Factoree never overrules the gate of the repository.

## Out
- A re-run of the failed job by Factoree. It needs the GitHub permission Actions write, and each install must approve it.
- A label for flaky tests. A test that fails is a defect to repair.
- A failed check on a pull request that Factoree did not open.

## How I know it works
- A pull request whose preview check fails because the preview host is full gets no commit. The comment and the Linear response hold the line from the job log.
- The state check of that head says that a CI check failed for a reason outside the change.
- A later review with no new finding on the same head starts no run.
- A person frees the host and runs the check again. It passes, and Factoree does nothing more.
- A pull request with a failed unit test still gets a repair commit.
