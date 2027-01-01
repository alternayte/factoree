---
title: Product settings
description: "Every setting of a product, of its background work and of the workspace retro, with the API field, type, default and limits."
generated: true
editUrl: false
sidebar:
  order: 5
---

You find the settings on the page of the product. Each member of the Linear workspace can read them, and an admin of the workspace can change them. The API field is the name in the HTTP API. A default is the value of a new product.

## General

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Name** | `name` | text | Required | The name of the product in the UI. |
| **Organization skills repository** | `organizationSkillsRepository` | text; matches `^[^/]+/[^/]+$` | Not set | The GitHub repository, as `owner/repository`, whose skills each run of the product can use. |

## Limits

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Run time limit (minutes)** | `maxRunMinutes` | whole number; 1 to 600 | `90` | The working time of one run. Waits for an answer, a run slot or a sandbox do not count. |
| **Silence limit (minutes)** | `silenceMinutes` | whole number; 1 to 240 | `10` | The minutes without output after which Factoree stops an agent session and tries again. A session that still works gets at least 35 minutes. |
| **Refiner criteria limit** | `refinerCriteriaLimit` | whole number; 1 to 50 | `20` | The most criteria of one run. An issue that needs more criteria fails and asks for a split. |
| **Base run** | `baseRun` | `true` or `false` | `true` | Runs the checks of a passed run one time against the base commit, to show whether each check depends on the change. |
| **Repair budget (attempts)** | `repairMaxAttempts` | whole number; 0 to 10 | `2` | The most repairs of one run. `repair.maxAttempts` in `.factoree/config.yaml` replaces it. |
| **Sandbox retention (hours)** | `sandboxRetentionHours` | whole number; 0 to 720 | `24` | The age, from its preparation, at which Factoree deletes the work sandbox of an ended run. Factoree looks for old sandboxes every 15 minutes. |
| **Parallel runs** | `maxConcurrentRuns` | whole number; 1 to 100 | `2` | The most runs at one time. More runs wait as `QUEUED`, in the order of delegation. |
| **Automatic follow-ups per PR** | `automaticFollowUpLimit` | whole number; 1 to 20 | `3` | The most follow-up runs that review apps and failed CI checks start on one pull request. A decision of a person has no limit. |

## Skill registry

The skill registry as one object. Send `null` to remove it. Store the service key first, as the product secret `SKILL_REGISTRY_KEY`.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| API only | `skillRegistry.kind` | `skael` | Not set | The kind of the registry. Skael is the only kind. |
| **Registry URL** | `skillRegistry.url` | text; matches `^https?://\S+$` | Not set | The base URL of the registry. A save checks that the registry answers. |
| **Set** | `skillRegistry.set` | text | Not set | The set of skills for the runs. An empty set gives each released skill. |

## Policy

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Default autonomy** | `defaultAutonomy` | `L0`, `L1`, `L2`, `L3`, `L4` | `L0` | How far a run goes by itself. `L0` reports only. `L1` implements and opens no pull request. `L2` opens a draft. `L3` opens a pull request that is ready for review. `L4` also turns on GitHub auto-merge. A product that is pending runs at `L0`. |
| **Risk caps** | `riskCaps` | map; each: `L0`, `L1`, `L2`, `L3`, `L4` | `security`: `L2`, `authentication`: `L2`, `authorization`: `L2`, `payments`: `L2`, `billing`: `L2`, `cryptography`: `L2`, `database-migration`: `L2`, `infrastructure`: `L2`, `secrets`: `L2` | The highest autonomy level for an issue with a Linear label. A label that is not in the list has no cap. The label `self-improvement` never goes above `L2`. |
| **Changes to checks** | `checkFilePolicy` | `hold`, `draft`, `allow` | `hold` | What a change to a file that defines a check, or a weaker test, does. `hold` (**Hold the merge**) keeps auto-merge off. `draft` (**Open a draft**) opens a draft. `allow` (**Allow**) only lists the files. |
| **Allowed domains** | `allowedDomains` | list of text | Empty | The hosts that a sandbox of the product can reach, one for each line. For opencode, include the host of the model provider. Factoree adds the host of Claude Code itself. A repository can only narrow the list. |

## Cost limits

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Cost cap per run (USD)** | `maxRunCostUsd` | number; more than 0, at most 1000000 | Not set | The most that the agent sessions of one run can cost. At the cap, the run ends as `COST_CAP_REACHED`. Empty means no cap. |
| **Monthly budget (USD)** | `monthlyBudgetUsd` | number; more than 0, at most 1000000 | Not set | The budget of one calendar month in UTC. When it is spent, new runs wait as `WAITING_FOR_BUDGET`. Empty means no budget. |

## Agents per role

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Runner** | `defaultRunner` | `opencode`, `claude` | `opencode` | The coding agent of each role that names no other: opencode or Claude Code. |
| **Model** | `model` | text | Not set | The model of each role that names no other. Write `provider/model` for opencode, and an alias or a `claude-` id for Claude Code. Without it, the runner selects its own default. |
| **Runner** | `runners` | block | Not set | The runner of one role. `null` means the default runner. |
| **Model** | `models` | block | Not set | The model of one role. `null` means the default model, when the role uses the default runner. |
| **Effort** | `effort` | block | Not set | The reasoning effort of one role. `null` means the default of the runner. For the setup agent, `null` means the effort of the implementer. |

## Sandbox providers

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Sandbox providers** | `sandboxProviderIds` | list of text; at most 50 | Empty | The providers that the runs can use. An empty list permits each enabled provider. |

## App change issues

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Issues per merged setup** | `appChangeIssues` | `one_per_change`, `one_for_all` | `one_per_change` | How Factoree creates Linear issues for the app changes that a merged setup names: one issue for each change (`one_per_change`), or one for all changes (`one_for_all`). |

## Review apps

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Muted review apps** | `reviewAppDenyList` | list of text; at most 50; each: matches `^[a-z0-9][a-z0-9-]{0,99}$` | Empty | The slugs of the GitHub Apps whose review findings Factoree ignores, one for each line. |
| **Early Sayso review** | `earlySaysoReview` | `true` or `false` | `true` | Sends each verified patch to Sayso before the pull request opens. It has an effect only when the install has a Sayso connection. **Preview.** |

## Product goal

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Goal** | `productGoal` | text; at most 16 KiB | Not set | What the product must achieve, in Markdown. The retro agent, the mapper and the explorer read it. Runs do not. |

## Retro data

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Keep transcripts** | `keepTranscripts` | `true` or `false` | `false` | Keeps the redacted output and the tool inputs of each agent session of a run or a benchmark trial. Each member of the workspace can read them, and the retro agent reads them. |
| **Retro data retention (days)** | `retroRetentionDays` | whole number; 7 to 365 | `30` | The days that kept transcripts, signal results and web results stay. |
| **Web research** | `webResearch` | `true` or `false` | `false` | Lets the retro agent search the web. The install needs an Exa API key. |
| **Automatic test reviews** | `automaticTestReviews` | `true` or `false` | `false` | Lets a retro start a test review of a repository with a slow test command. **Preview.** |
| **Evidence retention (days)** | `evidenceRetentionDays` | whole number; 1 to 3650 | Not set | The days after which Factoree deletes video and traces from the object store. Screenshots, logs and documents stay. Empty keeps everything. |

## Roles

Each role can have its own runner, model and effort. In the API, the key of the map is the role.

| Role | What it does |
|---|---|
| `refiner` | Turns the issue into criteria and checks. |
| `implementer` | Changes the code. |
| `validator` | Plans the checks that a user of the change makes. |
| `reviewer` | Reviews the change, and sorts the findings of review apps. |
| `setup` | Writes `.factoree/config.yaml` in a setup run. |
| `investigator` | Finds the cause of a production error. |
| `mapper` | Lists the areas of a repository for a QA sweep. |
| `explorer` | Uses one area of the running product in a QA sweep. |
| `refuter` | Tries to disprove a finding of a QA sweep. |

## Error sources

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Minimum events** | `minEvents` | whole number; 1 to 100000 | `10` | The events in 14 days that an error needs before Factoree investigates it. **Preview.** |
| **Issues per day** | `dailyIssueCap` | whole number; 0 to 100 | `5` | The most Linear issues that error watch creates in one UTC day. More errors wait for the next day. **Preview.** |
| **Cost per day, USD** | `dailyCostCapUsd` | number; 0 to 10000 | `10` | When the investigations of one UTC day cost this much, no new one starts until the next day. An investigation that runs can go over it. The cost counts toward the monthly budget. **Preview.** |

## PR proofs of a repository

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Prove other pull requests** | `mode` | `off`, `asked`, `automatic` | `off` | When Factoree proves a pull request that it did not open. `off` proves none. `asked` proves one after a comment `@<app> check` by a user with write access. `automatic` also proves each ready pull request with a linked issue, two minutes after the last push. **Preview.** |
| **Fail the check when a requirement fails** | `failsCheck` | `true` or `false` | `false` | On, a failed requirement turns the GitHub check `Factoree proof` red. Off, the check stays grey. **Preview.** |

## QA sweep

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Schedule** | `schedule` | `off`, `daily`, `weekly` | `off` | When it runs: `off`, `daily` or `weekly`. |
| **Day** | `weekday` | whole number; 1 to 7 | `1` | The day of a weekly schedule. `1` is Monday and `7` is Sunday. |
| **Time** | `hour` | whole number; 0 to 23 | `2` | The hour at which it starts. |
| **Time zone** | `timeZone` | text | `UTC` | The IANA time zone of the hour, for example `Europe/London`. |
| **Cost cap per sweep (USD)** | `costCapUsd` | number; 1 to 1000 | `10` | The cost at which no new agent session of the sweep starts. The cost counts toward the monthly budget. |
| **Issues per day** | `dailyIssueCap` | whole number; 0 to 100 | `5` | The most Linear issues that Factoree creates by itself in one day. More faults wait for the next day. |
| **Repositories** | `excludedRepositories` | list of text; at most 200; each: at most 200 characters | Empty | The repositories that a sweep skips. In the UI, turn off the switch of the repository. |

## Retro

These settings apply to the whole Linear workspace. You find them on the **Retro** page.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Schedule** | `schedule` | `off`, `daily`, `weekly` | `off` | When it runs: `off`, `daily` or `weekly`. |
| **Day** | `weekday` | whole number; 1 to 7 | `1` | The day of a weekly schedule. `1` is Monday and `7` is Sunday. |
| **Time** | `hour` | whole number; 0 to 23 | `9` | The hour at which it starts. |
| **Time zone** | `timeZone` | text | `UTC` | The IANA time zone of the hour, for example `Europe/London`. |
| **Products in scope** | `productIds` | list of text; at most 200 | Empty | The products that the retro reads. An empty list means each active product. |
| **Runner** | `runner` | `opencode`, `claude` | Not set | The runner of the retro agent. `null` means the default runner of the product. |
| **Model** | `model` | text | Not set | The model of the retro agent. `null` means the default model of the product. |
| **Effort** | `effort` | text | Not set | The reasoning effort. `null` means the default of the runner. |
| **Cost cap (USD)** | `costCapUsd` | number; more than 0, at most 1000 | `5` | The most that one retro can cost over all its products. |
