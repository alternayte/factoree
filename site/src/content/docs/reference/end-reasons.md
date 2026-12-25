---
title: End reasons
description: "Each reason for which a run fails, with its category, its meaning and the steps that you take."
generated: true
editUrl: false
sidebar:
  order: 2
---

The run page and the message in Linear name the reason. The category groups the reasons that need the same kind of action. The metric `factoree_runs_failed_total` has a label for each.

## What you can do after a failed run

| Action | Effect |
|---|---|
| Reply in the Linear thread | Starts a follow-up run. The refiner reads your reply as a decision. The run gets a new sandbox and a new repair budget. |
| Reply `publish as draft`, or select **Publish as draft** on the run page | Opens a draft pull request from the last patch. Factoree refuses, and says why, when the run has no patch, when the review found a `blocker`, or when the patch did not reproduce its hash. |
| Wait | After a fault outside the issue, the configuration and the change, Factoree starts one recovery run by itself. It starts at once, or after 10 minutes when the model provider was unreachable. A change set, a follow-up run on a pull request and a run at its cost cap get none. **Preview.** |

A question in Linear waits 24 hours for its answer. Then the run ends.

## Reasons

### `RUN_TIMEOUT`

Category: `TIMEOUT`.

The run used its whole time limit. Waits for an answer, for a run slot and for a sandbox do not count.

1. Open the run page and find the stage that took the time.
2. Split the issue, or raise **Run time limit (minutes)** on the product page.
3. Reply in the Linear thread with guidance. The reply starts a follow-up run.
4. To get the last patch as it is, reply `publish as draft`.

### `STOPPED_BY_HUMAN`

Category: `CANCELLED`.

A person stopped the run in Linear or on the run page. The run ends as `CANCELLED`.

1. Do nothing if the stop was intended.
2. Delegate the issue again to start a new run. A reply starts nothing.

### `CONFIGURATION_INVALID`

Category: `CONFIGURATION`.

The configuration of the repository, the product or the install stopped the run. Examples are a config file that is not valid, a bootstrap that fails, a host that is not on the allow list, and a sandbox with too little memory or disk. The run ends as `FAILED_CONFIGURATION`.

1. Read the message. It names the fault, and each missing host with the place to add it.
2. Repair what it names: `.factoree/config.yaml`, the product page or **Install settings**.
3. If the message names memory or disk, wait for the setup run that Factoree starts, and merge its pull request.
4. Reply in the Linear thread to start a follow-up run.

### `IMPLEMENTATION_FAILED`

Category: `AGENT`.

The session of the implementer ended before it completed its work. The message holds the end of its output.

1. Read the output in the message.
2. If it names a credential or a model, correct the secret or the model on the product page.
3. Reply in the Linear thread with guidance. The reply starts a follow-up run.

### `AGENT_HUNG`

Category: `AGENT`.

An agent session wrote no output for the silence limit, and so did the second session of the step. The implementer gets a second session only with a repair left.

1. Open the run page and read the last command of the session.
2. If a slow command is the cause, make the command write output, or raise **Silence limit (minutes)** on the product page above 35. A session that uses the processor, and a Claude Code session with an open command, already get 35 minutes.
3. If the model is the cause, select a different model for the role on the product page.
4. Reply in the Linear thread with guidance. The reply starts a follow-up run.

### `PROVIDER_UNREACHABLE`

Category: `INFRASTRUCTURE`. Recovery run: after 10 minutes.

An agent session could not reach the model provider, three times in the same step.

1. Wait for the recovery run. It starts after 10 minutes.
2. Check the status page of the model provider.
3. Check that the network of the sandbox provider can reach the model host.
4. If the recovery run fails too, reply in the Linear thread to start a follow-up run.

### `VERIFICATION_FAILED`

Category: `VERIFICATION`.

A verify command of the repository failed, and the repair budget is spent.

1. Read the output of the failed command on the run page.
2. Run the command on the base branch. If it fails there too, repair the base branch first.
3. Reply in the Linear thread with guidance. The reply starts a follow-up run.
4. To get the last patch as it is, reply `publish as draft`.

### `REFINEMENT_UNRESOLVED`

Category: `INPUT_UNRESOLVED`.

Factoree asked a question about the issue and got no clear answer, in 24 hours or in five rounds.

1. Read the last question in the Linear thread.
2. Reply with the answer. The reply starts a follow-up run.

### `REFINEMENT_UNAVAILABLE`

Category: `AGENT`. Recovery run: at once.

The refiner did not finish, or it wrote no usable proposal. A proposal with more criteria than the limit also ends here, and then no recovery run starts.

1. If the message names the criteria limit, split the issue or raise **Refiner criteria limit** on the product page. Then reply.
2. In all other cases, wait for the recovery run.
3. If the recovery run fails too, reply in the Linear thread to start a follow-up run.

### `CONTEXT_UNRESOLVED`

Category: `INPUT_UNRESOLVED`.

Two context sources with the same authority disagree, and nobody chose between them in time.

1. Read the two quotes in the Linear thread.
2. Reply and say which one is right.
3. Correct the wrong source, so that the next run does not ask again.

### `VALIDATION_UNRESOLVED`

Category: `INPUT_UNRESOLVED`.

The issue gives no result that Factoree can check, or the run has no frozen validation contract to use.

1. Write in the issue what a user or a caller sees when the change works.
2. Reply in the Linear thread to start a follow-up run.

### `TARGET_UNRESOLVED`

Category: `INPUT_UNRESOLVED`.

Factoree does not know which repository to change. Nobody answered the question, or the repository is not an accepted member of the product.

1. If the message names a repository that waits, accept it on the product page.
2. Reply with the repository as `owner/repository`. The reply starts a follow-up run.
3. To prevent the question, name the Linear project of the repository in `identity.linear.projects`.

### `VALIDATION_FAILED`

Category: `VALIDATION`.

An assertion of the validation contract failed, and the repair budget is spent.

1. Read the failed assertion and its evidence on the run page.
2. If the assertion is wrong, reply `Drop <key>.` with its key, or describe the correct result.
3. If the change is wrong, reply with guidance. The reply starts a follow-up run.
4. To get the last patch as it is, reply `publish as draft`.

### `VALIDATION_BLOCKED`

Category: `VALIDATION`. Recovery run: at once.

Factoree could not run a check, so it proved nothing. A repair cannot help. A block that the configuration causes starts no recovery run.

1. Read the reason of the blocked check on the run page.
2. If the preview, the services or a sign-in did not start, correct that part of `.factoree/config.yaml`.
3. In all other cases, wait for the recovery run.
4. If the recovery run fails too, reply in the Linear thread to start a follow-up run.

### `VALIDATION_MANUAL_REQUIRED`

Category: `VALIDATION`.

The contract holds an assertion that only a person can check.

1. Reply with a result that a command, an HTTP request or a page can show. The reply starts a follow-up run.
2. Or reply and drop the criterion.

### `REVIEW_BLOCKING_FINDINGS`

Category: `REVIEW`.

The reviewer, or Sayso, reported a finding that blocks the change, and the repair budget is spent. The run ends as `FAILED_REVIEW`.

1. Read the finding on the run page.
2. Reply in the Linear thread with guidance. The reply starts a follow-up run.
3. To get the last patch as it is, reply `publish as draft`. Factoree refuses the draft while the review names a finding with the severity `blocker`.

### `REVIEW_UNAVAILABLE`

Category: `REVIEW`. Recovery run: at once.

Factoree got no usable review, so it proved nothing about the change.

1. Wait for the recovery run.
2. If it fails too, select a different model for the reviewer on the product page.
3. If the recovery run fails too, reply in the Linear thread to start a follow-up run.

### `PATCH_HASH_MISMATCH`

Category: `PUBLICATION`.

The clean checkout did not reproduce the verified patch, so Factoree published nothing. Factoree also publishes no draft of this run.

1. Reply in the Linear thread to start a follow-up run.
2. If it happens again, report a defect with the run page and the message.

### `EMPTY_PATCH`

Category: `PUBLICATION`.

All checks passed and no file changed. The code can already do what the issue asks.

1. Check the behavior on the base branch. If it is correct, close the issue.
2. If it is not, reply and say what is missing. The reply starts a follow-up run.

### `PUBLICATION_FAILED`

Category: `PUBLICATION`. Recovery run: at once.

Factoree could not push the branch or open the pull request. When the repository or GitHub refuses the push for a fixed reason, no recovery run starts.

1. Read the answer of GitHub in the message.
2. If GitHub refused the access, open the settings of the GitHub App installation and accept the permissions.
3. If a repository rule refused the push, permit the branches that start with `factoree/`.
4. In all other cases, wait for the recovery run.
5. If the recovery run fails too, reply in the Linear thread to start a follow-up run.

### `SECRET_IN_PATCH`

Category: `SECURITY`.

The patch adds a secret that Factoree holds, or a new string in a known credential format. Factoree pushed nothing.

1. Read which file and which kind of secret the message names.
2. If the secret is real, replace it at its provider.
3. Reply and say how the code must get the value. The reply starts a follow-up run.

### `MERGE_CONFLICT_UNPREPARED`

Category: `INPUT_UNRESOLVED`.

A PR follow-up run could not prepare its sandbox on a merge with conflicts. The configuration is correct.

1. Merge the base branch into the branch of the pull request and resolve the conflicts by hand.
2. Push the merge.

### `HOST_CREDENTIAL_REFUSED`

Category: `CREDENTIAL`.

A private host refused the host credential of the product while Factoree prepared a sandbox.

1. Replace the secret of the host credential on the product page.
2. Reply in the Linear thread to start a follow-up run.

### `COMPLETION_INVARIANT_UNMET`

Category: `INTERNAL`.

Factoree could not prove that the change meets every condition of a finished run, so it did not report success.

1. Look at the message for a pull request.
2. If a pull request is open, review it by hand. No proof pack exists for it.
3. If no pull request is open, reply in the Linear thread to start a follow-up run.
4. Report a defect with the run page and the message.

### `COST_CAP_REACHED`

Category: `COST`.

The agent sessions of the run spent the cost cap per run of the product.

1. Read the cost of each session on the run page.
2. Raise **Cost cap per run (USD)** on the product page, or split the issue.
3. Reply in the Linear thread to start a follow-up run. It has its own cost cap.

### `INTERNAL_ERROR`

Category: `INTERNAL`. Recovery run: at once.

Factoree met an error that no other reason covers. The message gives the cause after `Cause:`.

1. Wait for the recovery run.
2. If it fails too, read the worker log of the same time.
3. If the recovery run fails too, reply in the Linear thread to start a follow-up run.
4. Report a defect with the cause.

## Outcomes of a setup run

A setup run has its own list. The product page shows the outcome beside the repository.

| Outcome | Ended | Meaning | What you do |
|---|---|---|---|
| `queued` | No | The setup run waits for its start. | Wait. |
| `running` | No | The setup agent writes the configuration, or Factoree proves it in a new sandbox. | Wait. |
| `proposed` | Yes | Every part passed its proof. The pull request is open. | Review and merge the pull request. |
| `partial` | Yes | At least the bootstrap and one verify command passed. The pull request holds the parts that passed. | Read the setup report. Merge the pull request, or correct the failed part and start the setup again. |
| `failed` | Yes | No pull request opened. For example, the bootstrap failed, no verify command passed, a host refused a credential, the patch holds a secret, or the agent session failed. | Read the message and the setup report. Correct the cause and start the setup again. |
| `merged` | Yes | A person merged the pull request. Runs use the new configuration. | Do nothing. |
| `unchanged` | Yes | The proven configuration equals the one on the default branch, so no pull request opened. | Do nothing. |
| `closed` | Yes | The pull request closed with no merge. A person closed it, or a newer setup replaced it. | Do nothing after a newer setup. In the other case, start the setup again when you want a new proposal. |
