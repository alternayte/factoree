# Sayso integration

Amends `docs/specs/sayso-early-review.md` (the request, the missing review, the proof pack), `docs/specs/pr-feedback-loop.md` (the "Fixed in" reply), DI-21.454 (the "Done" reply) and DI-21.536 (the L4 hold). Needs a Sayso release that holds the part "Sayso side".

## What it does
Sayso reviews a patch with the goal of the ticket in hand, not only its title. The implementer gets the proof of each Sayso finding, and can contest a finding that is wrong. Sayso checks that answer against the code and decides. Each reply and each hold on a pull request says what is true: a finding is "fixed" only when Sayso closed it.

## Decisions

### What Sayso gets
- The request holds one `description`: the goal, the criteria, the requirements without a check and the constraints of the ticket. Sayso reads it as background data, as it reads the body of a pull request — a review that does not know the intent misses a wrong behaviour.
- Sayso gets no list to tick off — Factoree's own reviewer judges the contract, and a longer context makes a review worse.
- Factoree redacts and cuts the description, as it does each outside text — a ticket can hold a secret.

### A contested finding
- The implementer can answer a Sayso finding with a reason and at least one `path:line`, and leave the code as it is — a repair for a wrong finding makes good code worse.
- The answer goes to Sayso with the next early review of the run. Sayso treats it as a claim and withdraws the finding only when the code shows it — an agent claim is never evidence.
- An answer uses the repair of its attempt — a contest must not extend the budget.
- A finding can be contested once per pull request. A finding that Sayso keeps follows the normal rule — two agents must not argue without an end.
- The proof pack lists each contested finding with the answer and the decision of Sayso — a person must see what was argued away.

### What the implementer and the person see
- The implementer gets the evidence detail, the test path and the challenge reason of each finding, as quoted data — a repair without the proof is a guess.
- The proof pack says that Sayso reviewed the patch and found nothing that blocks, with the link and the cost — silence looks the same as no review.
- The product page shows the Sayso mode of each repository — `off` and `shadow` turn the early review off, and nobody sees why.

### Replies that are true
- "Fixed in <commit>" goes only to a Sayso finding that Sayso closed. An open finding gets no reply — the reply hides it from the next follow-up run.
- A human decision whose only frozen criteria are Not proven gets the reply of a request that no check proves, and not "Done" — FAC-111 on 0.49.3 said "Done" for two checks that proved nothing.
- The proof pack says that the pull request is a draft only when it is one — a follow-up run leaves an open pull request open.

### Waits and holds
- A paused review, the `sayso:skip` label and a spent Sayso budget keep the L4 hold. The state check names the cause and how to release it — a person chose to skip the review, not to merge without one.
- A status, a mode or a reason that Factoree does not know ends the wait at once, as a missing review with that word — today the run waits 30 minutes.
- The line of a missing review says what Sayso waited for — the operator must see a full queue.
- A stopped run cancels its early review — a review that nobody reads costs money.

### Sayso side
- Sayso accepts `description` and `answers`, and returns the decision on each answer, the cost, the app slug and the reason of a head that it skips.
- A head whose early review still runs has the status of that review, and not `none` — Factoree plans without the findings today.
- Sayso posts a finished early review again until GitHub accepts it — a GitHub fault leaves the pull request with no check today.
- A service key can cancel an early review that it requested.
- The body timeout of the request fits a 10 MB patch on a slow line.

### Two products, two releases
- Factoree reads the Sayso version from the connection, and sends a new field only to a version that knows it — Sayso refuses unknown fields.
- Each Sayso release holds the schema of its service API. Factoree stores a copy, and a test compares its client with it — nothing finds a drift today.

## Out
- A check of each criterion by Sayso.
- A decision of Factoree or of a person on a contested finding. `/sayso dismiss` and `/sayso override` stay as they are.
- A contest of a finding of another review app.
- A Sayso app in a personal GitHub account. Sayso needs an organization.

## How I know it works
- The Sayso page of an early review shows the goal and the criteria of the ticket.
- A run with a wrong Sayso finding leaves the code, and its proof pack shows the answer and that Sayso withdrew the finding.
- A run with a right finding that the implementer contests repairs it after Sayso keeps it.
- A pull request with a Sayso finding that is still open holds no "Fixed in" reply for it, and the next follow-up run takes it.
- A run with a clean Sayso review says so in its proof pack, with the link and the cost.
- With the `sayso:skip` label, an L4 pull request stays open, and the state check names the label.
- A stopped run shows its early review as cancelled in Sayso.
- With Sayso 0.5.0, a run gets its early review as before.
