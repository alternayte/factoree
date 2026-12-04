# PR comments

Amends `docs/specs/pr-feedback-loop.md` (the 👀 reaction, the thread replies, the triggers and the mid-run events) and `docs/specs/pr-live-state.md` (the comments Factoree posts). Closes GitHub issue 119. Replaces the per-comment tracking layer of issue 115.

## What it does
Each human decision on a Factoree pull request gets an answer on GitHub at the end of the run that took it, whatever the end: the commit, the answer, no change with the reason, or the failure with its diagnosis. The 👀 reaction becomes 🚀 or 😕. Factoree reads each comment again when it takes it, so an edit counts and a deleted comment does not. A human push to the branch during a PR follow-up run stops that run, and one new run takes the new head and every open decision.

## Decisions
- No new table. The `pull_request_event` rows, the GitHub redelivery pass and the PR workflow state hold each comment until a run takes it. The outcome of each human decision is part of the run result. — Durability exists, and a second store only drifts.
- A run starts on a "request changes" review, or on a mention of `@<factoree app slug>` by a user with write access in a comment, a review body or a line comment of a submitted review. A submitted review whose body or any line comment mentions Factoree takes every line comment of that review. A "Comment" review with no mention starts nothing. — A run costs a sandbox, and a remark between humans is not an order.
- Factoree reads the comment and its review from GitHub when the workflow takes it. A deleted comment drops out. An edited comment counts with its new text. An `edited` action that adds a mention is routed. A line comment whose review is still pending waits for the review to be submitted. — A webhook body is old by the time settle ends.
- The outcome of a human decision comes from Factoree's checks: `done` when the run pushed a verified commit and every criterion that cites the decision passed, `answered` when the refiner answered a question, `no change` with the reason, and `failed` with the diagnosis of the run. — An agent claim is never evidence.
- Each human decision gets one reply at the end of its run: "Done in <sha12>", the answer, "No change: <reason>" or "Run failed: <diagnosis>". A line comment gets the reply in its thread. Other decisions share one PR comment, as today. The text passes the redactor before GitHub. — A run that ends with nothing must say why where the human asked.
- Each reply carries the hidden marker `<!-- factoree:decision:<key> -->`. The activity looks for the marker on the pull request before it posts, so a retry posts nothing twice. — Idempotency without a table.
- Factoree removes its 👀 at the end of the run and adds 🚀 for `done` and `answered`, and 😕 for `no change` and `failed`. — The reaction shows the result in the list of comments.
- Every reply removes the `@` from each mention it quotes, and never contains `@<factoree app slug>`. — A reply must not page people or start Factoree again.
- A mention on a closed or merged pull request gets a one-line reply and 😕. A mention from a user without write access gets no reply. — A reply to each read-only user lets anyone spam the pull request.
- The prompt of a human decision holds, as context: for an outdated line comment, its `diff_hunk` and "made against <sha12>, now outdated, locate it by the hunk"; for a reply in a thread, the earlier comments of that thread, at most 10; for a review app finding that the decision references by label, such as "fix S-1", the whole thread of that finding, at most 10 comments, in place of its first comment only; for a `suggestion` block, an instruction to apply it. — The implementer needs the code the human saw, and a later reply in a finding's thread often holds the real defect.
- A push to the branch by anyone other than Factoree, while a PR follow-up run holds and before it pushes, stops the run with the `pull_request` stop source and the reason "the branch moved". The new head and the queued decisions start one run after settle. A new comment during a run waits in the queue as today. — The no-force push refuses after a move, so the rest of that run is waste. A comment does not make the current run wrong.
- In a change set, human decisions on any open member join the set plan. A mention on a merged member gets the closed-or-merged reply. — One verified set answers every member.
- `docs/quickstart.md` lists the events `issue_comment`, `pull_request_review_comment` and `pull_request_review_thread` and the Actions read permission. — The manifest asks for them, and a manual setup misses them today.
- New workflow behaviour sits behind `patched()` gates. — Open PR workflows must replay.

## Out
- Resolving review threads. Factoree never resolves a thread.
- A Linear issue comment per run. The agent session activities stay the Linear report.
- A `pull_request_comment` table, comment states, checkpoints and a sweeper.
- Stopping a run for a new comment.
- A "Comment" review with no mention as a trigger.
- A soft notice after a number of comment runs, and a cap on human decisions.
- Challenging or declining a comment, command words other than the mention, images in comments, and unresolve as a signal.

## How I know it works
- A run that a mention started and that pushes nothing shows "No change: <reason>" in the thread, and the comment shows 😕 and no 👀.
- A run that fails shows "Run failed: <diagnosis>" under the mention.
- A mention that is fixed shows "Done in <sha12>" and 🚀.
- A reply that quotes "@alice please check" shows "alice please check" with no link to the user.
- A mention edited to new text before settle ends acts on the new text. A mention deleted before settle ends starts nothing.
- An edit that adds `@factoree` to an old comment starts a run.
- A "Comment" review with no mention starts nothing. The same review with `@factoree` in one line comment takes all its line comments.
- A human pushes to the branch during a PR follow-up run. The run stops as "the branch moved", and one new run starts on the new head.
- A mention on a merged pull request gets a one-line reply and 😕.
- "@factoree fix S-1" on a Sayso thread that holds a later Sayso reply gives the implementer both comments, and the comment shows 🚀 after the push. Sayso's automatic findings get the same replies and no reactions, as before.
- Redelivering a handled `issue_comment` posts no second reply.
- No thread on a Factoree pull request shows "resolved by" the Factoree app.
