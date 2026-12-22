# Unattended runs

Amends `docs/factoree-sdd.md` §23 and §50, `docs/specs/run-recovery.md`, `docs/specs/cost-limits.md`, `docs/specs/pr-review-merge-and-deploy.md` (the L4 gate) and DI-21.106.

## What it does
When a run fails for a reason outside the ticket, the configuration and the change, Factoree starts one recovery run by itself. The time a person takes to answer no longer uses the run limit. At L4, a pending or failed check holds the merge, and a corrected repository setting takes effect with no new pull request.

## Decisions

### Recovery run
- A recovery run is a new run of the same work item, in the same agent session, with a new work sprite and repair budget. — A fresh sandbox is the point of the second try.
- These failure reasons start one: `INTERNAL_ERROR`, `PROVIDER_UNREACHABLE`, `REFINEMENT_UNAVAILABLE`, `REVIEW_UNAVAILABLE`, `VALIDATION_BLOCKED` and `PUBLICATION_FAILED`. — In each one Factoree or a service failed, not the change.
- `PUBLICATION_FAILED` starts none when a pull request is open or when the run was refused for the protected core. — A second run would open a second pull request or meet the same refusal.
- No other reason starts one. — A human stop, a cost cap, a bad configuration, an open question, a spent repair budget and a secret all need a person. `PATCH_HASH_MISMATCH` can show tampering, and `AGENT_HUNG` already had its second try.
- One delegation or one human reply gets at most one recovery run, and a recovery run never starts another. — A fault that stays must reach a person.
- After `PROVIDER_UNREACHABLE` it starts after 10 minutes. The others start at once. — Three tries already failed in a row.
- Its cost cap is what the failed run left of the cap. With nothing left, none starts. — Both runs together stay inside the number the operator set.
- It takes a run slot, a sandbox slot, the monthly budget check and drain mode as any new run. — No path goes around a limit.
- Linear gets one line with the failure and the start of the recovery run. The failure post with its request for a reply comes only when the recovery run also fails, and it names both runs. — A person is asked only when needed.
- A stop during the 10 minutes, or a reply, cancels the pending recovery run. A reply starts a follow-up run as today. — A human outranks the automatic step.
- The run page links both runs, and the Results page counts recovery runs and how many succeeded. — A rising count shows a fault that recovery hides.
- PR follow-up runs, set runs, setup runs and retros get none. — The pull request or the page stays, and its next event starts the work.

### Human wait
- The time in `WAITING_FOR_INPUT` and `BLOCKED_TARGET` moves the run deadline and goes into `waitedMs`, as a slot wait does. — A person is not a slow agent.
- One wait lasts at most 24 hours. The run then ends with the `_UNRESOLVED` reason of its question. — A waiting run holds a run slot and a sandbox.
- When the sandbox ended during the wait, Factoree prepares a new one at the same base SHA. — No implementation exists yet, so nothing is lost.

### L4 gate
- L4 waits while any check on the head is pending. A failed check on the head holds it, unless the check of that name also failed on the base. — GitHub calls a pull request with a failed optional check `unstable` and still merges it.
- Factoree reads the L4 gate again at each pull request event and at the 6 hour re-read, also after `unavailable`. — An operator who corrects the repository setting must not need a new pull request.
- A human who turned auto-merge off stays the last word. — That state is a decision, not a fault.

## Out
- More than one recovery run.
- A recovery run for a failed check, a failed validation or a blocking finding.
- Merge without a person based on a risk score, and a shadow mode for L4.
- A filter for hidden text in tickets.

## How I know it works
- A run whose worker raises an internal error ends FAILED, and its agent session shows one line and a new run. No reply is needed.
- When that second run also fails, Linear asks for a reply and names both runs, and no third run starts.
- A run stopped by a person, or ended by its cost cap, starts no recovery run.
- An answer given 3 hours after the question continues the run on a product with a 90 minute limit.
- At L4, a pull request with a failed optional check stays open, and the state check names the check.
- Turning on "Allow auto-merge" in the repository turns on auto-merge for an open L4 pull request within 6 hours.
- The Results page shows the number of recovery runs and how many succeeded.
