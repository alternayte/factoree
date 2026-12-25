---
title: Limits and defaults
description: "The limits that Factoree applies to runs, sandboxes, checks and background work, and where you change each one."
generated: true
editUrl: false
sidebar:
  order: 7
---

The word "Fixed" means that no setting changes the limit. The [product settings](/reference/product-settings/) and the [install settings](/reference/install-settings/) list every setting.

## Runs

| Limit | Value | Where you change it |
|---|---|---|
| Working time of a run | 90 minutes. Range: 1 to 600 | **Run time limit (minutes)** on the product page |
| Parallel runs of a product | 2. Range: 1 to 100 | **Parallel runs** on the product page |
| Repairs of a run | 2. Range: 0 to 10 | **Repair budget (attempts)** on the product page, or `repair.maxAttempts` in `.factoree/config.yaml` |
| Criteria of a run | 20. Range: 1 to 50 | **Refiner criteria limit** on the product page |
| Question rounds of a run | 5 | Fixed |
| Wait for one answer | 24 hours | Fixed |
| Wait before a recovery run after an unreachable model provider | 10 minutes **Preview.** | Fixed |
| Cost of a run in USD | None. Range: more than 0, at most 1000000 | **Cost cap per run (USD)** on the product page |
| Cost of a product in one month in USD | None. Range: more than 0, at most 1000000 | **Monthly budget (USD)** on the product page |
| Share of the monthly budget at which the UI warns | 80% | Fixed |

## Agent sessions

| Limit | Value | Where you change it |
|---|---|---|
| Silence before Factoree stops a session | 10 minutes. Range: 1 to 240 minutes | **Silence limit (minutes)** on the product page |
| Longest command of an agent | 30 minutes | Fixed |
| Sessions of one step when the model provider does not answer | 3 | Fixed |
| Skills in the prompt of the implementer | 50 | Fixed |

## Context

| Limit | Value | Where you change it |
|---|---|---|
| Images of an issue | 10, each at most 10 MiB | Fixed |
| Links of an issue | 10, each at most 1 MiB | Fixed |
| Context items in the first prompt | 20, together at most 64 KiB. An agent can open the others. | Fixed |
| External context files in the work sandbox | 50, together at most 4 MiB | Fixed |
| Reference repositories that Factoree selects by itself | 3 | Fixed |

## Sandboxes

| Limit | Value | Where you change it |
|---|---|---|
| Size of a sandbox on Kiln and E2B | 4 vCPUs, 4096 MB of memory | **Install settings > Sandbox providers**. For one repository, `sandbox.vcpus` and `sandbox.memoryMb` in `.factoree/config.yaml` |
| Disk of a sandbox | 16384 MB | `sandbox.diskMb` in `.factoree/config.yaml` |
| Sandboxes that a run reserves | 3 | Fixed |
| Age at which Factoree deletes the work sandbox of an ended run | 24 hours. Range: 0 to 720 | **Sandbox retention (hours)** on the product page |
| Time that Factoree skips a provider after a failed create | 5 minutes | Fixed |
| Time of the bootstrap | 30 minutes | Fixed |
| System packages of a repository | 50, installed in at most 10 minutes **Preview.** | Fixed |
| Wait for healthy services | At most 600 seconds | `services.waitTimeoutSeconds` in `.factoree/config.yaml` |
| Host credentials of a product | 8, each with at most 4 redirect hosts and 50 GitHub repositories | Fixed |
| Registry mappings of a product | 16 | Fixed |

## Checks

| Limit | Value | Where you change it |
|---|---|---|
| Wait for the preview | At most 600 seconds | `preview.timeoutSeconds` in `.factoree/config.yaml` |
| One step of a browser check | 30 seconds. Range: 5 to 300 | `validation.browser.stepTimeoutSeconds` in `.factoree/config.yaml` |
| One browser check | 180 seconds. Range: 30 to 1800 | `validation.browser.scenarioTimeoutSeconds` in `.factoree/config.yaml` |
| Time that one check polls an HTTP address | At most 120 seconds | Fixed |
| Probes of a repository | 20 | Fixed |

## Pull requests

| Limit | Value | Where you change it |
|---|---|---|
| Automatic follow-up runs of one pull request | 3. Range: 1 to 20 | **Automatic follow-ups per PR** on the product page |
| Findings that one follow-up run takes | 50 | Fixed |
| Quiet time before Factoree reads the reviews | 2 minutes | Fixed |
| Longest wait for a review app | 30 minutes | Fixed |
| Longest wait for an early Sayso review | 30 minutes **Preview.** | Fixed |
| Time that Factoree follows the deploys after a merge | 14 days | Fixed |

## Retro

| Limit | Value | Where you change it |
|---|---|---|
| Runs that one session reads | 200 | Fixed |
| Findings of one session | 20 | Fixed |
| Product goal | 16 KiB | Fixed |
| Queries of a signal source | 10 | Fixed |
| Result of one query | 256 KiB. At most 1 MiB | The query of the signal source |
| Headers of a signal source | 10 **Preview.** | Fixed |
| Transcript text that the UI and the API show | 32 MiB **Preview.** | Fixed |
| Retention of transcripts, signal results and web results | 30 days. Range: 7 to 365 | **Retro data retention (days)** on the product page |

## Test review (Preview)

| Limit | Value | Where you change it |
|---|---|---|
| Sandboxes of one review | 3 | Fixed |
| Duration of one review | 4 hours | Fixed |
| Test time at which a retro starts a review | A median over 5 minutes, from at least 5 runs | Fixed |
| Time between two automatic reviews of one repository | 30 days | Fixed |
| Caught faults before Factoree proposes a removal | 20 | Fixed |

## Error watch (Preview)

| Limit | Value | Where you change it |
|---|---|---|
| Time between two checks | 15 minutes | Fixed |
| Time between two checks that an alert starts | 5 minutes | Fixed |
| Window in which Factoree counts the events | 14 days | Fixed |
| Spike of a known error | At least 50 events, and at least 10 times the usual count | Fixed |
| Duration of one investigation | 4 hours | Fixed |

## QA sweep (Preview)

| Limit | Value | Where you change it |
|---|---|---|
| Duration of one sweep | 12 hours | Fixed |
| Explorers at the same time | 3 | Fixed |
| Areas of one repository | 40 | Fixed |
| Findings of one explorer | 10 | Fixed |
| Times that Factoree repeats a finding | 3 | Fixed |

## Benchmark (Preview)

| Limit | Value | Where you change it |
|---|---|---|
| Configurations | 2 to 4 | The form of the benchmark |
| Past runs | At most 20, from the last 60 days | The form of the benchmark |
| Trials of one configuration on one run | 3. At most 5 | The form of the benchmark |
| Trials at the same time | 3 | Fixed |

## Webhooks

| Limit | Value | Where you change it |
|---|---|---|
| Redeliveries of one failed GitHub delivery | 3 | Fixed |
| Age of a delivery that GitHub sends again | 3 days | GitHub fixes it |
