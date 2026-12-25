---
title: Install settings
description: "Every setting of a Factoree install, of its sandbox providers and of the self retro, with the API field, type, default and limits."
generated: true
editUrl: false
sidebar:
  order: 6
---

You find the settings in **Install settings**. Only an install admin can change them: an admin of the Linear workspace that set up the install. A change applies with no restart.

## Settings that the environment locks

When one of these variables is set, it wins and the UI shows the control as locked.

| Control | Variables |
|---|---|
| **Install settings > Evidence store** | `FACTOREE_EVIDENCE_STORAGE` |
| **Install settings > Object store** | `FACTOREE_S3_ENDPOINT`, `FACTOREE_S3_BUCKET`, `FACTOREE_S3_REGION`, `FACTOREE_S3_ACCESS_KEY`, `FACTOREE_S3_SECRET_KEY`, `FACTOREE_TRANSCRIPT_S3_ENDPOINT`, `FACTOREE_TRANSCRIPT_S3_BUCKET`, `FACTOREE_TRANSCRIPT_S3_REGION`, `FACTOREE_TRANSCRIPT_S3_ACCESS_KEY`, `FACTOREE_TRANSCRIPT_S3_SECRET_KEY` |
| **Install settings > Web search** | `FACTOREE_WEB_SEARCH_EXA_API_KEY` |
| **Install settings > Self retro**, the credential fields | `FACTOREE_SELF_RETRO_CREDENTIAL` |

## GitHub App

The GitHub addresses.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **GitHub URL** | `github.baseUrl` | URL | `https://github.com` | The address of GitHub, or of your GitHub Enterprise Server. |
| **GitHub API URL** | `github.apiBaseUrl` | URL | `https://api.github.com` | The address of the GitHub API. For Enterprise Server it ends with `/api/v3`. |
| **Webhook secret** | `github.webhookSecret` | text | Not set | The secret that GitHub signs each delivery with. Enter the value that the GitHub App holds. Factoree never shows it. |

## Linear app

The OAuth application in Linear.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Client ID** | `linear.clientId` | text | Not set | The client id of the Linear application. |
| **Client secret** | `linear.clientSecret` | text | Not set | The client secret. You can write it and never read it back. |
| **Webhook signing secret** | `linear.webhookSecret` | text | Not set | The secret with which Factoree checks each Linear webhook. You can write it and never read it back. |

## Sandbox image

The image that each sandbox provider uses.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Sandbox image override (optional)** | `sandbox.image` | text; matches `^[^\s@]+@sha256:[0-9a-f]{64}$` | Not set | Your own sandbox image by digest, as `<name>@sha256:<hex>`. Without it, Factoree uses the image of its release. A change makes each repository start cold one time for each provider. |
| **Registry username (optional)** | `sandbox.registryUsername` | text | Not set | The user name for a private image. Set it together with the token. |
| **Registry token (optional)** | `sandbox.registryToken` | text | Not set | The token for a private image. You can write it and never read it back. |

## Git author

The author of the commits that Factoree publishes.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Name** | `gitAuthor.name` | text | `Factoree` | The name of the author. |
| **Email** | `gitAuthor.email` | text; an email address | `factoree@users.noreply.github.com` | The email address of the author. |

## Object store

One S3-compatible bucket for kept transcripts and evidence. Without a complete bucket, transcripts stay in PostgreSQL.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Endpoint** | `objectStore.endpoint` | URL | Not set | The URL of the S3 service. |
| **Bucket** | `objectStore.bucket` | text | Not set | The name of the bucket. |
| **Region** | `objectStore.region` | text | Not set | The region of the bucket. Without it, Factoree uses `us-east-1`. |
| **Access key** | `objectStore.accessKey` | text | Not set | The access key. |
| **Secret key** | `objectStore.secretKey` | text | Not set | The secret key. You can write it and never read it back. |

## Web search

The web search of the retro agent.

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Exa API key** | `webSearch.exaApiKey` | text | Not set | The key of the Exa search API. A product that turns on **Web research** uses it. The query text goes to Exa. |

## Sayso

The connection to Sayso, which reviews the pull requests. **Preview.**

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Sayso URL** | `sayso.url` | text | Not set | The address of the Sayso web page. A new address needs its service key in the same save. **Preview.** |
| **Service key** | `sayso.serviceKey` | text | Not set | The key with which Factoree calls Sayso. You can write it and never read it back. **Preview.** |

## Evidence store

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Evidence store** | `evidenceStorage` | `linear`, `s3`, `filesystem` | `linear` | Where new evidence goes: `linear`, `s3` or `filesystem`. `s3` needs an object store that passed **Test object store**. Old evidence stays where it is. |

## Sandbox providers

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Name** | `name` | text; at most 60 characters | Required | The name of the provider in the UI. |
| **Provider** | `type` | `kiln`, `e2b`, `fly-sprites`, `local` | Required | The kind of the provider: a Kiln host, an E2B account or a Sprites account. `local` is for tests only. |
| **Kiln URL, or API URL (optional)** | `url` | URL | Not set | The address of the Kiln host. For E2B and Sprites, set it only for your own server. |
| **API key** | `apiKey` | text | Not set | The key of the provider. You can write it and never read it back. |
| **Live sandbox limit (optional)** | `maxLive` | whole number; at least 1 | Not set | The most live sandboxes. A run holds 3. Without room, the run goes to the next provider or waits. Empty means no limit. |
| **vCPUs per sandbox (optional)** | `vcpus` | whole number; 1 to 32 | `4` for Kiln and E2B | The vCPUs of one sandbox. A change builds a new template. |
| **Memory per sandbox in MB (optional)** | `memoryMb` | whole number; 1024 to 1048576 | `4096` for Kiln and E2B | The memory of one sandbox. A change builds a new template. |
| **Memory budget in MB (optional)** | `memoryBudgetMb` | whole number; 1024 to 16777216 | Not set | The memory that all live sandboxes can use together. A run holds 3 times its sandbox size. Empty means no budget. |
| **Largest sandbox: vCPUs (optional)** | `maxVcpus` | whole number; 1 to 32 | `32` for Kiln, `8` for E2B | The most vCPUs that a repository can ask for. A repository that asks for more runs on a different provider. |
| **Largest sandbox: memory in MB (optional)** | `maxMemoryMb` | whole number; 1024 to 1048576 | The memory budget for Kiln, `8192` for E2B | The most memory that a repository can ask for. |
| **Priority** | `priority` | whole number; 1 to 100 | `1` | `1` is the best. Runs go to the best provider that has room. Providers with the same priority share the runs. |
| **Runs can use this provider** | `enabled` | `true` or `false` | `true` | Turn it off to give the provider no new run. |

## Self retro

| Setting | API field | Type and limits | Default | Meaning |
|---|---|---|---|---|
| **Schedule** | `schedule` | `off`, `daily`, `weekly` | `off` | When it runs: `off`, `daily` or `weekly`. |
| **Day** | `weekday` | whole number; 1 to 7 | `1` | The day of a weekly schedule. `1` is Monday and `7` is Sunday. |
| **Time** | `hour` | whole number; 0 to 23 | `9` | The hour at which it starts. |
| **Time zone** | `timeZone` | text | `UTC` | The IANA time zone of the hour, for example `Europe/London`. |
| **Runner** | `runner` | `opencode`, `claude` | Not set | The runner of the self retro agent. `null` means Claude Code. |
| **Model** | `model` | text | Not set | The model of the self retro agent. `null` means the default of the runner. |
| **Effort** | `effort` | text | Not set | The reasoning effort. `null` means the default of the runner. |
| **Cost cap (USD)** | `costCapUsd` | number; more than 0, at most 1000 | `5` | The most that one self retro can cost. |
| **Credential name** | `credentialName` | text; matches `^[A-Z][A-Z0-9_]{1,63}$` | Not set | The environment name under which the runner reads the credential. Without it, the name is `ANTHROPIC_API_KEY`. |
| **Runner credential** | `credential` | text; at most 4096 characters | Not set | The model credential of the install. You can write it and never read it back. |
| **Model host** | `modelHost` | text | Not set | The only host that an opencode session can reach. opencode needs it. Claude Code ignores it. |
| **Allow reports to the Factoree upstream** | `upstreamReports` | `true` or `false` | `true` | Lets an install admin open a GitHub issue form with a finding, with the data of the install removed. Factoree sends nothing by itself. |
