---
title: Setup runs
description: "How Factoree writes the configuration of a repository, proves each part in a fresh sandbox, and proposes only what passed."
since: 0.6.0
specs: [repository-setup-and-services]
sidebar:
  order: 2
---

A [setup run](/reference/glossary/) writes the `.factoree/config.yaml` of one repository, proves it, and opens a pull request with the parts that passed. A person merges that pull request. Until then, nothing in the repository changes.

```mermaid
flowchart TD
    accTitle: The stages of a setup run
    A["Setup starts"] --> B{"Last setup unchanged, same inputs?"}
    B -->|yes| C["Skipped: copies the last report"]
    B -->|no| D["Setup agent writes .factoree/"]
    D --> E["Factoree proves each part in a fresh sandbox"]
    E --> F{"Bootstrap and a verify command passed?"}
    F -->|no| G["Failed: report, no pull request"]
    F -->|yes| H["Pull request with the proven parts"]
    H --> I["A person merges"]
    I --> J["Issues for the app changes"]
    I --> K["Warm snapshot"]
```

## What starts one

A workspace admin starts a setup from the product page. Factoree also starts one by itself in two cases:

- **After app changes.** Every app-change issue of a setup ended, and at least one of their pull requests merged.
- **After a sandbox fault.** A preparation step or a check of a run ran out of memory or disk.

One setup runs per repository at a time. A setup waits up to 6 hours for room on a sandbox provider before the agent session, and up to 6 hours again before the proof. It does not count toward **Parallel runs**.

## The agent proposes

The setup agent reads the repository in a sandbox. It takes each command from what the repository already runs: first the CI workflows, then the dev container, the Dockerfile and the task runner. It writes only under `.factoree/`. If it changes any other file, Factoree refuses the setup.

The agent gets the names of the test secrets of the product, never their values. It also gets the parts that the last setup could not prove, so it can try them again.

## Factoree proves

The run of the agent is not evidence. Factoree creates a new sandbox, applies the proposal, and limits the network to what a run would reach. A host that the proposal does not name can make a part fail. It then checks each part:

| Part | What proves it |
|---|---|
| Bootstrap | The command passes in a fresh sandbox. |
| Services | The compose stack starts and the seed passes. |
| Verify commands | Each command exits with code 0. |
| Test report and coverage | The command writes a report in a format that Factoree reads. |
| Probe | The command exits with code 0 and prints output. |
| Preview | The app answers on its ready URL. |
| Account | Factoree signs the account in with its own browser. |

On a provider with warm snapshots, Factoree adds a [warm proof](/reference/glossary/). It takes a snapshot of the proof sandbox after the bootstrap and the services passed. It restores the snapshot, runs both again, and runs the other checks there. This finds a bootstrap that passes only the first time.

## Only proven parts reach the pull request

A part that failed stays out of the configuration. The report names it under "Not proven, so left out", with the reason and the last lines of its output. A part can fail because another part failed: without a preview, no account can sign in.

Factoree opens no pull request in these cases:

- The bootstrap failed, or no verify command passed.
- The patch holds a secret.
- A host refused a credential of the product during the proof.
- The proven configuration is the same as the one on the default branch. The setup is then `unchanged`.

The body of the pull request is the [setup report](/reference/glossary/). It lists the proven parts, the parts left out, the fakes, the app changes, and the hosts that the sandbox reached or that Factoree denied. On E2B, the hosts come from the DNS log of the sandbox. When that log is missing, the report has no host list.

When a newer setup opens its pull request, it closes the older open one of the same repository.

## App changes

Some parts need a change to the app itself, such as a hard-coded API URL. The setup agent may not make that change. It names it in the report.

After a person merges the setup pull request, Factoree creates a Linear issue for each app change and delegates it by itself. Each issue then starts a [new run](/concepts/beyond/run-kinds/), which costs money. An `unchanged` setup has no pull request, so its issues start when it ends. A skipped setup creates no issue. Factoree creates no second issue for a change that an open issue already requests. You can choose one issue for all changes in **App change issues** on the product page.

When all these issues ended and at least one pull request merged, a follow-up setup tries the missing parts again. Factoree checks this at each push to the default branch, so the follow-up starts at the first push after the last issue ended.

## A setup with the same inputs costs nothing

Factoree computes a [setup input key](/reference/glossary/) from the head commit of the default branch and the setup prompt. When the key matches the last ended setup and that setup was `unchanged`, Factoree starts no sandbox and no agent. It copies the last report.

Any other setup usually costs one session of the setup agent. A session that hangs can start once more. Both end after 60 minutes in total. The cost counts toward the monthly budget of the product. You choose the setup agent in **Agents per role**. By default, it uses the default runner and model of the product, and the effort of the implementer.

## Related

- [Set up a repository](/guides/configure/set-up-a-repository/)
- [Repository setup problems](/troubleshoot/repository-setup-problems/)
- [Outcomes of a setup run](/reference/end-reasons/#outcomes-of-a-setup-run)
