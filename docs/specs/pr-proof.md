# PR proof

Amends `docs/factoree-sdd.md` §1 and §3, `docs/specs/pr-feedback-loop.md` (mentions on a pull request that Factoree did not open), `docs/specs/linear-first.md` (GitHub issues as a source of requirements only), `docs/specs/proof-without-a-page.md`, `docs/specs/sandbox-provider-spillover.md` (one more kind of background work), `docs/specs/cost-limits.md` (one more cost in the monthly budget, and a spent budget starts no proof instead of a held one), `docs/specs/by-eye-criteria-and-selector-recheck.md` and `docs/specs/requirements-without-a-check.md` (how a criterion with no check shows) and `docs/specs/results-page.md` (proofs are left out).

## What it does
Factoree proves the work in a pull request that it did not open, from any agent or person. It reads the linked Linear or GitHub issue, freezes the criteria, and runs a check for each one on the new code and on the old code in fresh sandboxes. It posts one comment with the result and the evidence per criterion, and one GitHub check named `Factoree proof`. It changes no code.

## Decisions

### Requirements
- The criteria come from the linked issue only, never from the pull request description or the code. — An agent claim is never evidence.
- A linked issue is a Linear key in the title or the branch name, or an issue that the description names after a closing word, "part of" or "refs". — A plain mention of an issue promises nothing.
- With no linked issue, the check is grey and says "No requirements found", and Factoree starts no sandbox and no session. — It must cost nothing.
- A closing word, or a Linear key in the title or the branch name, says that the pull request does the whole issue. After "part of" or "refs", a criterion that fails on both the old and the new code reads "Not in this pull request" and not "Failed". — One issue can need several pull requests.
- A criterion that the issue leaves unclear reads "Unclear", with the question. Factoree does not wait for an answer. — No agent session exists, and a person can edit the issue and ask again.
- The frozen criteria stay for each later push. An edit of the issue freezes new ones, and the comment says so. — A push must not move the target.
- The comment names the issue, its author and the time of its last edit. — A reader must see when the requirements came after the code.

### Start
- Each repository has the setting "Prove other pull requests": Off, When asked or Automatic. It starts Off. — A team picks its own cost.
- In both active modes, the comment `@<factoree app slug> check` from a user with write access starts a proof, also on a draft. — A team can try it before it pays for each pull request.
- Automatic starts a proof on each ready pull request with a linked issue, bot authors included, when it had no new push for 2 minutes. — Agents open these pull requests.
- A new push cancels the open proof of that pull request. Automatic then proves the new head. — Only the newest head counts.
- A pull request from a fork gets no proof in any mode, and the answer to a comment says so. — Its author has no write access, and the sandbox holds secrets of the product.
- The repository needs a merged Factoree setup. The `.factoree/` files come from the merge base. — A pull request must not change what judges it.

### Proof
- The refiner proposes the criteria, and a fresh validator writes the checks. No implementer and no reviewer runs. — Sayso or another review app finds the bugs, and Factoree proves the requirements.
- The old code is the merge base. The labels and the one sharper round are the ones of `proof-without-a-page.md`. — One proof means the same on every pull request.
- A criterion whose check fails on the new code reads `Failed`. No repair starts. — Factoree changes no code.
- A criterion that no check can prove, such as one that a person judges by eye, reads `Needs a person`. — Factoree must not count as proven what it did not run.
- When the pull request edits or deletes an existing test file, Factoree runs the original files against the new code and lists the result. It never changes the check. — A reader must see a weakened test, and only a person can tell it from a wanted change.
- Factoree does not run the other verify commands. — The CI of the repository does that.
- Factoree never pushes to the branch, opens no pull request and never approves or merges. The comment gives each failure with what Factoree saw and the steps to repeat it. — Any agent or person can then fix it.

### Result
- The check is green when there is at least one criterion and every criterion is `Proven` or `Holds`. Each other result is grey. — A fault of Factoree must not block the work of another person.
- The repository switch "Fail the check when a requirement fails" starts off. With it on, a failed criterion turns the check red after its check fails a second time in the same sandbox. — A team measures Factoree before it lets Factoree block.
- `Not proven`, `Unclear`, `Needs a person`, `Not in this pull request`, a failed start and a fault of Factoree are never red. — None of them shows wrong code.
- Factoree updates its one comment in place. — A busy pull request must stay readable.

### Cost and records
- A PR proof is background work with its own workflow and record. It takes no run slot, and a run takes its sandbox when no other room is left. The proof then starts again. — The delivery of Factoree comes first.
- Its cost counts toward the monthly budget of the product, and a spent budget starts no proof. — The money is real.
- The repository page lists each proof with its pull request, result, cost and time. The results of runs leave proofs out. — Proofs must not change the delivery numbers.

## Out
- An install with no Linear workspace, and sign-in with GitHub.
- Jira and other issue trackers.
- A fix by Factoree, a code review by Factoree, and the pull request description as a requirement.
- Pull requests from forks.

## How I know it works
- A pull request with no linked issue shows a grey `Factoree proof` with "No requirements found", and its proof has no cost.
- A pull request by another agent that does what its GitHub issue asks turns green, and the comment shows each criterion failing on the old code and passing on the new code.
- The same pull request with one missing criterion is grey with the switch off and red with it on.
- A "part of" pull request shows the missing criterion as "Not in this pull request" and is not red.
- A push during a proof cancels it, and the comment then shows the new head.
- A comment from a user with read access, and a comment on a pull request from a fork, start no proof.
- A pull request that deletes a test file lists that file in the comment.
