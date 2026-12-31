# QA finding re-check

Amends `docs/specs/qa-sweep.md` ("Issue and fix" and "Page").

## What it does
A QA finding can wait for days before it gets an issue, and its defect can go away in that time. Factoree now repeats the check of a proven finding on the current default branch before it creates the issue. When the check passes there, Factoree closes the finding as fixed and creates no issue. This holds for the issues that Factoree creates by itself and for "Create issue" on the QA page.

## Decisions
- The re-check comes before the issue, not at the start of the fix run. — Linear then holds only work that is still needed.
- Factoree repeats the check only when the head of the default branch differs from the commit of the last proof. — The same commit gives the same result.
- The re-check runs the stored entry of the finding 3 times, each time in a new sandbox at the head. — It is the rule that proved the finding.
- When all 3 runs pass, the finding becomes `fixed`, and the page names the commit on which it passed. It gets no issue. — The defect is gone.
- When all 3 runs fail with the signature of the finding, Factoree creates the issue. The issue names the new commit and shows the new runs. — The fix run starts from evidence of the current code.
- With any other result, the finding stays open, shows that result and gets no issue from Factoree. — A person must judge a check that changed its answer.
- When the app does not start, the finding keeps its earlier proof and waits. The page shows the reason. Factoree tries again on the next day, or when a person presses "Create issue" again. — A broken default branch says nothing about the defect.
- The refuter does not run again. The issue names the commit that the refuter read. — The re-check costs no model session.
- For its own issues, Factoree starts a re-check only while the day has a free issue slot. A finding that is fixed uses no slot. — A sandbox for a finding that must wait is a waste.
- "Create issue" on a proven finding starts the re-check and answers at once. The page shows "Checking on" with the branch name until the result is there. — The runs take longer than a page request can wait.
- During a re-check, the finding accepts no second "Create issue" and no "Dismiss". — One finding makes one issue.
- "Create issue" on a finding that no check proved creates the issue at once, as before. — It has no proof to repeat, and no run starts for it.
- The issue names the person who pressed the button, and it uses no slot of the daily cap, as before. — The person made the decision.
- A re-check is background work. It waits while a run needs a sandbox, and a run can take its sandbox. — Real work never waits.
- A new sweep of the product does not stop a re-check. — A person can press the button at any time.

## Out
- A re-check of each open finding at each sweep.
- A re-check at the start of a fix run, and for error watch.
- A check of findings of the kind `look`, and of findings that are flaky or not reproduced.

## How I know it works
- A proven fault waits for the daily cap, and its defect is fixed on the default branch. On the next day the finding shows `fixed` with the commit, no issue appears, and the next waiting finding gets the slot.
- A proven fault waits for the daily cap, and another commit lands on the default branch. On the next day its issue names the new commit and 3 failed runs on it.
- "Create issue" on an expectation that the default branch still breaks shows "Checking on main", and then one delegated issue with the name of the person.
- "Create issue" on an expectation that the default branch no longer breaks shows `fixed`, and no issue and no run appear.
- "Create issue" on a finding whose repository has no new commit creates the issue with no new sandbox.
- With a default branch whose app does not start, the finding stays open and shows the reason.
