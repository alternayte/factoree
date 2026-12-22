# Sayso early review

Amends `docs/factoree-sdd.md` §40 to §42, `docs/specs/pr-feedback-loop.md` (the settle, the acting verdict and the L4 conditions), DI-21.206, DI-21.209 and DI-21.212. Needs alternayte/sayso#38, #39 and #40.

## What it does
Factoree sends the captured patch to Sayso before it opens the pull request. Sayso reviews it at the same time as Factoree's own reviewer. Blockers and confirmed majors enter the repair loop of the run. When the pull request opens, Sayso posts its finished review of the same patch and starts no second round. For later pushes and for other review apps, the fixed waits go away.

## Decisions

### Connection
- Install settings hold the Sayso URL and a service key, with a connection test. — One Sayso serves the install.
- The product page has the switch "Early Sayso review", on when the install has a connection. — Setup does what it can, and one product can opt out.
- Factoree asks for an early review only when the Sayso mode of the repository is `comment` or `gate`. — `off` and `shadow` say that Sayso must not act there.
- Sayso accepts a service key that can request early reviews, and read review results, the version and the mode of a repository. — The key must not change Sayso settings or act as a person.

### The early review
- The request holds the repository, the base SHA, the patch, its SHA-256, the tree SHA of base plus patch, the work item title and the run URL. Sayso fetches the base with its own read-only token and applies the patch. — No unpublished commit reaches GitHub.
- The run id and the attempt key the request. — A retried activity starts no second review.
- The request leaves after deterministic verification passes and the secret scan of the patch is clean, when the reviewer session starts. — A failing patch deserves no review, and a secret must not leave Factoree.
- Factoree's own reviewer stays. — It judges the frozen contract, which Sayso does not see, and it writes the summary and the reading guide.
- A later attempt names the earlier early review. Sayso keeps its ledger and checks the open findings again. — A repair needs proof that the finding is gone.
- In a change set, each target gets its own early review. — A Sayso review belongs to one repository.
- A PR follow-up run also asks for an early review before it pushes, and names the pull request. — The ledger of that pull request then applies.

### Findings
- A finding that Sayso marks as blocking starts a repair. So does a major with test, trace or call path evidence whose challenge outcome is `confirmed` or `downgraded`. They skip finding triage. — Sayso already proved them to the triage standard, and `downgraded` is a blocker that the challenge confirmed as a major.
- A pre-existing finding is listed only. — The bug is also at the base commit, and this change did not add it.
- A major that Sayso did not challenge is listed only. — `challenge_min_severity` can leave majors unchallenged.
- These findings, failed user validation and reviewer blockers of one attempt share one repair. — A repair costs more than the wait.
- Any other finding is listed on the pull request. It starts no run and does not hold L4. — Small remarks must not spend the repair budget.
- When the budget ends, an open blocker fails the run with `REVIEW_BLOCKING_FINDINGS`. An open confirmed major is published, listed first under "Needs your attention", and holds L4. — A major is not proof that the change is unusable.
- A blocker that Sayso does not mark as blocking counts as a major. — `block: false`, evidence from reasoning alone and a missing challenge each remove the mark, and Sayso owns that rule.
- With no verdict 30 minutes after the request, or on a Sayso error, Factoree publishes, says that the early review is missing, and records a run event. — An outage of the reviewer must not fail good work. A Sayso round can take longer, because its limit is a setting and leaves out the wait for an agent slot.

### After publication
- When the merge base and the tree SHA of a new head match a finished early review, Sayso posts that review and its check on the head, and starts no round. This holds for a draft too. An early review that still runs then becomes the round of that head. — The same bytes need one review.
- Sayso skips the debounce on a head whose commit has a `Factoree-Run` trailer. — Factoree pushes one finished commit.
- With a connection, Factoree reads the Sayso verdict, severities and override from the Sayso API, not from the check conclusion. — `neutral` covers a blocker in comment mode, a minor and a failed round.
- A Sayso override on the head counts as a passed review. — A maintainer decided it, and the stored verdict stays `blocking`.
- The PR workflow plans as soon as every review app with a check on the head has completed it, and no human decision is held. The 2 minute quiet window stays for an app with no check and for a human. — A completed check is the end of that review.
- With a connection, L4 waits for a finished Sayso review of the head from the moment the pull request opens. — Today Factoree knows a review app only after its first review, so L4 can merge first.

## Out
- An early review by another review app. They keep the pull request path.
- Sayso in place of Factoree's own reviewer.
- A second severity setting in Factoree.
- A push of the unpublished patch to GitHub.

## How I know it works
- "Test connection" in Install settings shows the Sayso version.
- A run whose first patch has a Sayso blocker shows one repair on its run page, and its pull request opens with that finding marked fixed.
- The pull request shows the Sayso check complete within a minute of opening, and the Sayso review page lists one round for that head.
- A draft pull request with a finished early review shows the Sayso check.
- A pull request whose only open finding is a minor starts no PR follow-up run.
- With Sayso stopped, a good run still opens its pull request, and the proof pack says that the early review is missing.
- At L4, auto-merge stays off until Sayso finishes the head, on a repository whose ruleset does not name the Sayso check.
- After a push to a Factoree pull request, the follow-up run starts within a minute of the last review app check.
