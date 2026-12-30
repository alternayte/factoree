---
title: Comparison
description: "Factoree beside GitHub Copilot cloud agent, Grok Build cloud agents (Cursor), Devin and OpenAI Codex cloud, with a source for each claim."
sidebar:
  order: 4
---

This page compares Factoree with four hosted coding agents. Each statement about another product comes from its official documentation, read on 2026-12-25. Those pages change. Follow the link before you decide.

The documentation of Cursor cloud agents at `cursor.com/docs/cloud-agent` now opens the documentation of Grok Build, so this page uses that name.

## Where the code runs

| Product | Place |
|---|---|
| Factoree | In a sandbox at Kiln, E2B or Fly Sprites, with your account. The control plane runs on your infrastructure. |
| Copilot cloud agent | In a cloud sandbox that GitHub hosts, or in a GitHub Actions job on a GitHub-hosted runner or a runner that you configure ([source](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github)). |
| Grok Build cloud agents | In isolated virtual machines of Grok Build ([source](https://docs.grok.com/build/agents-window/cloud-agent)). With self-hosted machines, the commands run on your machine, and the agent loop and the inference stay at Grok Build ([source](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted)). |
| Devin | In a virtual machine in the cloud of Cognition, or in a single-tenant VPC that Cognition hosts for you. The "brain" always runs in the cloud of Cognition ([source](https://docs.devin.ai/enterprise/deployment/overview)). |
| Codex cloud | In a cloud workspace of OpenAI, one for each task ([source](https://learn.chatgpt.com/docs/cloud)). |

## Who runs the checks

| Product | Checks before or on the pull request |
|---|---|
| Factoree | Factoree runs the verify commands and the check of each criterion, in a sandbox that the implementer did not touch. A separate agent reviews the change. |
| Copilot cloud agent | GitHub checks the code with CodeQL, the GitHub Advisory Database, secret scanning and Copilot code review, and the agent tries to resolve the issues before it completes the pull request ([source](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations)). |
| Grok Build cloud agents | The agent builds, tests and uses the changed software in its own virtual machine ([source](https://docs.grok.com/build/agents-window/cloud-agent)). |
| Devin | After it creates a pull request, Devin can run the app, follow a test plan and record a video. You select **Test the app**, or turn on **Pre-approve testing** ([source](https://docs.devin.ai/work-with-devin/testing-and-recordings)). |
| Codex cloud | In the environment that the Linear and GitHub integrations use, the agent runs commands in a loop, runs checks and tries to validate its work ([source](https://learn.chatgpt.com/docs/environments/cloud-environment)). Codex code review can review the pull request ([source](https://learn.chatgpt.com/docs/third-party/github)). |

## What evidence you get

| Product | Evidence |
|---|---|
| Factoree | The pull request lists each criterion with its result. The proof pack in Linear adds the page after the change, a video with a label for each step, the check commands and the cost. For a run in one repository, it also adds the page before the change and the result on the base commit, unless the product turned this off. |
| Copilot cloud agent | Each commit message links to the session logs, and the commits are signed ([source](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations)). |
| Grok Build cloud agents | Screenshots, videos and log references are attached to the pull request. A setting embeds them in the description on GitHub ([source](https://docs.grok.com/build/agents-window/cloud-agent/capabilities)). |
| Devin | An annotated video arrives as a message in the session ([source](https://docs.devin.ai/work-with-devin/testing-and-recordings)). |
| Codex cloud | You inspect the changed files and the check results of the task, and then open a pull request ([source](https://learn.chatgpt.com/docs/cloud)). |

## Trackers and code hosts

| Product | Linear | Code hosts |
|---|---|---|
| Factoree | Yes. It is the only tracker. | GitHub.com and GitHub Enterprise Server |
| Copilot cloud agent | [Yes](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear) | GitHub |
| Grok Build cloud agents | [Yes](https://docs.grok.com/build/agents-window/integrations/linear) | [GitHub, GitLab, Azure DevOps and Bitbucket Cloud](https://docs.grok.com/build/agents-window/cloud-agent) |
| Devin | [Yes](https://docs.devin.ai/integrations/linear) | [GitHub, GitLab, Bitbucket and Azure DevOps](https://docs.devin.ai/enterprise/deployment/overview) |
| Codex cloud | [Yes](https://learn.chatgpt.com/docs/third-party/linear) | [GitHub and GitLab](https://learn.chatgpt.com/docs/cloud) |

## What the others do and Factoree does not

- **No service to operate.** All four products are hosted. With Factoree, you operate the API, the worker, PostgreSQL and Temporal.
- **More code hosts.** Grok Build, Devin and Codex cloud also work with GitLab. Factoree works with GitHub only.
- **Work with no issue.** You can start a task in Codex cloud from the web, a phone or a desktop app, also with no repository ([source](https://learn.chatgpt.com/docs/cloud)). A Factoree run needs a Linear issue.
- **Other operating systems.** Copilot cloud agent can use a Windows environment through GitHub Actions ([source](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/about-cloud-sandboxes)). A Factoree sandbox is Linux.
- **Control of the desktop.** In Grok Build, you can take over the desktop of the agent ([source](https://docs.grok.com/build/agents-window/cloud-agent)). Factoree has no such control.

## What Factoree does

- You run the control plane, and its source code is open under `AGPL-3.0-only`.
- You choose the model provider for each agent role.
- It freezes the criteria, and the way to prove each one, before the implementer starts.
- It checks the change in a different sandbox from the one where the change was written.
- By default, for a change in one repository, it runs the checks on the base commit too, and marks a check that does not depend on the change as the plan said.
- It refuses to publish a patch whose hash differs from the patch that it checked.

## Related

- [When to use it](/overview/when-to-use-it/): the needs, the costs and the limits of Factoree.
- [Evidence](/concepts/system/evidence/): how Factoree decides that a change passes.
- [Security model](/concepts/system/security-model/): what an agent can read and reach.
