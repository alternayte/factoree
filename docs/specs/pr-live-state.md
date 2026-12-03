# PR live state

Amends `docs/specs/pr-feedback-loop.md` (the start post of a PR follow-up run goes to the agent session only), `docs/specs/pr-review-merge-and-deploy.md` (the GitHub App permissions) and `docs/specs/pr-body-for-humans.md` (commit messages). Closes GitHub issue 175. Shares a convention with alternayte/sayso#33.

## What it does
Each Factoree pull request has one `Factoree` check run on its head. The check run states what Factoree does now, why, and what comes next: a wait for the reviews to settle, a triage, a PR follow-up run, a bring-current or a base conflict, and the result. Each commit that Factoree pushes names its cause and its run in git trailers. A human and another agent read both on GitHub, with no Linear access.

## Decisions
- Factoree keeps one check run named `Factoree` per head SHA of each pull request it published, from the start of the PR workflow on that head. — A check run belongs to one commit, and the checks box is where readers look first.
- The check run updates in place and adds no comment. — The state changes often, and a comment per change is noise.
- The states:
  - `queued` while the reviews settle: "Waits for the reviews of <sha> to settle: <apps> pending, until <time> UTC at the latest".
  - `in_progress` during a PR follow-up run, a triage or a bring-current: what it does, and the findings, checks, decisions or conflict files that started it.
  - `completed` after it: "Pushed <sha>: …", "No commit: triage kept no finding", or the handover to a human.
  - `completed` while Factoree waits for the next event: "Next: Factoree acts on a review app finding, a failed check, a human decision or a base conflict". — Each state answers "now" and "next".
- The conclusion is `success` after a push or while Factoree waits, and `neutral` for no commit or a handover to a human. It is never `failure`. — The check informs. It must not gate a merge.
- The summary holds the start post of the PR follow-up run, a link to the run page and a link to the Linear agent session. The start post also goes to the agent session, as before. — A GitHub reader sees why the run started without Linear access.
- A new head gets a new check run. Factoree completes the check run of the old head as `neutral` with "Superseded by <sha>". — No stale `in_progress` stays on an old commit.
- In a change set, each pull request has its own check run. — Each pull request has its own head.
- Settle and the L4 merge gate keep ignoring Factoree's own checks (`src/domain/pull-requests/review-apps.ts`, `auto-merge.ts`). — Factoree must not wait for itself.
- The GitHub App manifest asks for `checks: write` in place of `checks: read`. — A check run needs write access.
- An installation that has not accepted `checks: write` answers 403. Factoree then records a run event, skips the check run, and goes on. The install settings and the setup page show that the installation must accept the new permission. — The state is information, and a missing permission must not stop a run.
- Each commit that Factoree pushes ends with git trailers:
  - `Factoree-Cause:` with `<review app slug> <finding ids>`, `ci <check name>`, `human <login>`, `base-conflict <base>` or `bring-current <base>`, one trailer per cause.
  - `Factoree-Run:` with the run page URL.
  - The first publication has `Factoree-Run:` only. — Git parses trailers, and a human, Sayso and `git log --format='%(trailers:key=Factoree-Cause)'` read them. The current `Run ID:` lines are not trailers, because the key holds a space.
- The pull-request activities receive the run page URL builder that the evidence activities use today. — The check run and the trailer link to the run page.

## Out
- A required status check. Factoree never asks a ruleset to require its check.
- A comment per state change, or a "Now" section in the pull request body.
- Commit statuses for this state. `factoree/change-set` stays as it is.
- Changes in Sayso. alternayte/sayso#33 tracks them.
- Check runs on pull requests that Factoree did not publish.

## How I know it works
- A review app review on a Factoree pull request shows the `Factoree` check as `queued` with the pending apps and the latest time.
- A PR follow-up run shows the check as `in_progress` with the findings it handles, and the summary links the run page and the agent session.
- The push of that run shows the check as `completed` and `success` with the new SHA. The old head's check shows "Superseded by <sha>".
- A triage that keeps no finding shows "No commit: triage kept no finding" and `neutral`.
- `git log -1 --format='%(trailers:key=Factoree-Cause)'` on a follow-up commit names the review app and the finding ids.
- An installation without `checks: write` still runs the PR workflow, records the run event, and the install settings show the permission to accept.
