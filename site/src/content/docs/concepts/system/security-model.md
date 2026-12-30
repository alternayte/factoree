---
title: Security model
description: "The trust boundaries of Factoree, what an agent can read and reach, what leaves your network, and what an attacker in an issue can and cannot do."
sidebar:
  order: 8
---

Factoree treats an agent, the code that it writes and the text of an issue as untrusted. A prompt is not a boundary. Each boundary below is held by a mechanism outside the agent.

## The boundaries

```mermaid
flowchart LR
    accTitle: The trust boundaries of Factoree
    accDescr: People and webhooks reach the control plane after a check of identity. The control plane holds the credentials. Sandboxes return only data and a patch, and reach only the allowed hosts.
    P["People: Linear sign-in"] --> C
    H["Webhooks: signature check"] --> C
    subgraph CP["Your infrastructure"]
        C["API and worker"] --- D["Database: encrypted credentials"]
    end
    C -- "code, prompt, model key" --> S["Sandbox: agent and checks"]
    S -- "patch, results" --> C
    S -- "allow list only" --> N["Allowed hosts"]
    C -- "verified patch" --> G["GitHub"]
```

| Boundary | What holds it |
|---|---|
| Internet to API | Factoree checks the signature of each Linear and GitHub webhook before it uses the content. |
| Person to UI and API | Sign-in with Linear. Only a member of a connected workspace gets in. Factoree reads the members at each sign-in and every 15 minutes, so a person who [leaves the workspace](/operate/manage-access/) loses access. |
| Agent to the control plane | The agent runs at the sandbox provider, not on the machine of the worker. |
| Agent to the network | The sandbox provider blocks each host that is not on the [allow list](/concepts/system/egress-and-credentials/). |
| Agent to GitHub | No credential with write access enters a sandbox, and the checkout there has no push URL. The worker pushes from its own clean checkout. |
| Implementer to the checks | The checks run in new sandboxes that receive only the patch. |

## Who can do what

- **A member** of the Linear workspace can read the runs, the settings and kept transcripts of that workspace.
- **An admin** of the Linear workspace can also change the products and their settings.
- **An install admin** is an admin of the workspace that set up the install. Only this person changes the install settings.
- **A person who can delegate an issue in Linear** can start a run. Linear decides who that is.
- **A person with write access to the repository** can give Factoree a decision on a pull request. Factoree ignores a mention or a request for changes from other people on GitHub. A reply in the Linear thread of an open pull request is also a decision, so Linear decides who can give one there.

## What an agent can read and reach

An agent can read:

- the target repositories, and the reference repositories of the run
- the issue, its human comments, its images and the followed links
- the frozen context of the run
- the runner credentials of the product, such as the model key
- a test secret that you marked for the implementer

An agent cannot read the database, the master key, the GitHub App key, the Linear credentials, a host credential or a secret that you did not mark.

Factoree does not load the settings of the coding agent that a repository contains. Its hooks, MCP servers, plugins and permissions have no effect.

## What leaves your network

| To | What |
|---|---|
| Linear | Questions, progress, reports and the proof pack. By default, also the screenshots, videos, traces and logs. |
| GitHub | The verified commit, the pull request, the checks and answers to comments |
| Sandbox provider | The code, the prompts and the runner credentials, because the work happens there. Kiln and E2B also get the host credentials. |
| Model provider | What the coding agent sends: prompts, code and command output |
| Hosts that you allow | What a command in the sandbox sends |
| Sayso, Exa, a skill registry, context sources, error tools | Only after you connect them. Sayso gets the patch before the pull request opens, and Exa gets search text. |
| models.dev | A request for the public model catalog. It holds no data of your install. |

Factoree redacts the secrets that it knows from logs, transcripts and evidence in text form. It cannot redact a picture or a video. The [self retro](/guides/background/self-retro/) can prepare a report for the Factoree project. Factoree sends nothing to its maintainers by itself. An install admin opens a prefilled GitHub form and submits it.

## An attacker in an issue

A person who can write in an issue, a comment or a linked page can try to give instructions to the agent.

**What the attacker cannot do**

- Reach a host from the sandbox that is not on the allow list.
- Push to GitHub, or publish a patch that the checks did not see.
- Change the frozen criteria after the implementer starts.
- Raise the autonomy level with a label or a text.
- Make Factoree follow a link to any site. It follows only a Linear issue, an issue, pull request or file on GitHub in a repository of the product, and a link to a configured context source.
- Hide text from you in an issue, a comment on it, or an issue or pull request that it links. Factoree removes HTML comments and invisible characters before an agent reads the text, and reports what it removed. It does not do this for a linked file on GitHub, a document of a context source, or a review or comment on a pull request of Factoree.

**What the attacker can do**

- Influence the criteria. A false requirement in an issue looks like a requirement.
- Make the agent write a harmful change that passes the checks. The reviewer looks for defects, but it is also a model.
- Make the agent send data that it can read to a host on the allow list.
- Reach other hosts from a page. The browser of a check runs on the worker and opens the changed app. The allow list does not cover this browser, so the script of a page can call each host that the worker reaches. Limit the outbound network of the worker when that matters to you.

For these reasons, a person must read the change. Keep the default level at `L2` or `L3` when people outside your team can write in the issues.

## Limits that you must know

- **The model key is readable in the sandbox.** Use a separate key with a spending limit.
- **An allowed host is a way out.** Do not allow a host where any person can upload data, unless you need it.
- **The preview is public.** The address of a preview has a random name and no sign-in while the sandbox lives. Use test data.
- **An open link has no end date.** With the object store, a screenshot or a video opens for each person who has its link. Evidence retention deletes videos, and never screenshots.
- **On Fly Sprites, the coding agents are not owned by root.** A session there can change them in its own sandbox. On Kiln and E2B it cannot.
- **The scripts of a check come from the patch.** Factoree marks a change to such a file. By default, it then holds the automatic merge. With **Changes to checks** on **Allow**, it only lists the file.
- **At `L4`, a change can merge with no person.** Your branch rules are then the last gate. See [Autonomy levels](/concepts/system/autonomy-levels/).

## What you protect

- `FACTOREE_MASTER_KEY`. With the key and the database, a person can read each stored credential.
- The worker port 3001. Its health and metrics paths have no sign-in. Do not expose it.
- The setup token in the API log, until setup is finished.

## Report a vulnerability

Use a private vulnerability report on [GitHub](https://github.com/alternayte/factoree/security). Do not open a public issue. Only the latest release gets fixes.

## Related

- [Egress and credentials](/concepts/system/egress-and-credentials/): the hosts and secrets in detail.
- [Manage access](/operate/manage-access/): members, admins and API keys.
- [GitHub and Linear permissions](/reference/github-permissions/): each permission and its reason.
