---
title: GitHub and Linear access
description: "Each permission and event of the GitHub App and each scope of the Linear app, with the reason why Factoree needs it."
generated: true
editUrl: false
sidebar:
  order: 10
---

Setup creates the GitHub App with these permissions and events. When a release adds one, an owner of the GitHub organization accepts it on the page of the installation. **Install settings** names what an installation did not accept.

## GitHub App permissions

| Permission | Access | Reason |
|---|---|---|
| `contents` | `write` | Clones the repository, reads its files and pushes the branch of a run. |
| `pull_requests` | `write` | Opens and updates pull requests, reads reviews, and answers comments. |
| `workflows` | `write` | Pushes a change to a file in `.github/workflows`. GitHub refuses that push without it. |
| `issues` | `read` | Reads a GitHub issue that the Linear issue links to, and the issue that a pull request links for its proof. |
| `deployments` | `read` | Reads the deployments, for the link to the preview and for the deploys after a merge. |
| `metadata` | `read` | Lists the repositories of the installation. GitHub requires it for each App. |
| `checks` | `write` | Reads the checks of a pull request, and writes the `Factoree` check that shows what Factoree does now and the `Factoree proof` check. |
| `statuses` | `write` | Reads the commit statuses of a pull request, and sets `factoree/change-set` when a run changes several repositories. |
| `actions` | `read` | Reads the end of the log of a failed GitHub Actions job, so that a follow-up run can repair it. |

## GitHub App events

GitHub sends the events to `https://factoree.example.com/webhooks/github`.

| Event | What Factoree does with it |
|---|---|
| `push` | Reads a changed `.factoree/config.yaml`, updates the warm snapshot, and brings open pull requests up to date. |
| `deployment_status` | Adds the preview link to the run, and follows the deploy after a merge. |
| `pull_request` | Follows a merge, a close, a reopen, a new push and a change of the base branch. Starts the proof of a pull request that Factoree did not open. |
| `pull_request_review` | Takes the verdict of a review app, and a request for changes from a person. |
| `check_run` | Follows the checks on the newest commit. A failed check can start a follow-up run. |
| `status` | Follows the commit statuses on the newest commit. |
| `issue_comment` | Takes a comment on a pull request that mentions Factoree. |
| `pull_request_review_comment` | Takes a comment on a line that mentions Factoree, and the findings of a review app. |
| `pull_request_review_thread` | Follows which review threads are resolved. |

## Linear scopes

Factoree acts in Linear as an app, not as a person.

| Scope | Reason |
|---|---|
| `read` | Reads the delegated issue, its comments, its links, its blockers and the teams. |
| `write` | Posts in the agent session, changes the status of the issue, attaches the proof pack, and creates issues for findings. |
| `app:assignable` | Lets a person delegate an issue to Factoree. |
| `app:mentionable` | Lets a person mention Factoree in a comment. |

## Linear webhook

You turn on the webhook in the Linear application. Set its URL to `https://factoree.example.com/webhooks/linear` and select the agent session events. Factoree uses no other Linear event.
