# Linear first

Amends SDD P-06, §26 (Linear integration) and §52 (multi-tenant isolation), `docs/specs/release-0-1-0.md` (sign-in, README, setup page), `docs/specs/product-copy.md`, and DI-14.53.

## What it does
Factoree takes work only from Linear, and it says so before an operator installs it. The README, `docs/quickstart.md` and the first step of the /setup page state that Factoree needs a Linear workspace and a GitHub organisation or user account, why it needs each, and that it supports no other work source. Sign-in stays Linear only. New code in the domain, the workflows and the activities adds no Linear-named field, and a check enforces it.

## Decisions
- Linear is the only work source, the only sign-in and the tenant key. — The Linear agent session carries the evidence path best: a question with choices, a reply, a stop, links and status where the team plans.
- The README, the quickstart and the /setup page say: "Factoree needs a Linear workspace and a GitHub organisation or user account. You delegate work and answer Factoree's questions in Linear. GitHub holds the code and the pull requests. Factoree does not support other work sources." — An operator must know the requirement before the first install step.
- The text names a GitHub user account as well as an organisation. — The GitHub App installs on a user account, and `alternayte` is one.
- The /setup page shows the text on its first step, before the GitHub App step. — The operator reads it before the first change to the install.
- Sign-in stays Linear OAuth only. No GitHub sign-in, also not for read access. — A second identity provider needs a tenant and admin model that a Linear workspace alone defines today (DI-14.53).
- New code in `src/domain`, `src/workflows` and `src/activities` names a work item and an agent session only through `AgentSessionPort` and `WorkItemPort` (`src/domain/runs/ports.ts`). — The edge stays clean, so a second source later changes adapters and not the core.
- `checks/linear-names.sh` lists each distinct word that contains `linear` in any case in the tracked and untracked text files of `src/domain`, `src/workflows` and `src/activities`, and compares the list with `checks/linear-names.allow`. — 42 such words exist today, so a ban on all of them is not possible, and a frozen list stops new ones.
- The check fails on a word that is not in the allow file. It also fails on a word in the allow file that the source no longer holds. It also fails on a word in the allow file that the allow file did not hold at the merge base with `origin/main`. When `origin/main` is not reachable, the check skips only that comparison and says so. — The list can only shrink.
- `src/adapters` and `src/persistence` are outside the check. — Linear-named fields belong at the edge and in the schema.
- `npm run lint` runs the check after `checks/run-kind.sh`. — `just verify` and CI then run it with no new stage.
- The decision is recorded as a DI entry in `docs/build/decisions.md` at build time. — The decision log holds each choice the SDD leaves open.

## Out
- GitHub Issues as a second work source (option B of #135).
- A neutral inbound API and outbound events for any tracker (option C of #135).
- GitHub sign-in, for read access or any other access.
- GitLab, Bitbucket and Azure Repos as code hosts.
- Slack and Microsoft Teams as surfaces.
- SSO with SAML or OIDC.
- A rename of the Linear-named fields that exist today.

## How I know it works
- The README, `docs/quickstart.md` and the first step of /setup each show the requirement text.
- The sign-in page offers only "Sign in with Linear".
- A new field `linearCommentId` in `src/domain` fails `npm run lint` and names the word and the file.
- The same field in `src/adapters/linear` passes `npm run lint`.
- The removal of the last use of a word in the allow file fails `npm run lint` until the word leaves the file.
- `docs/build/decisions.md` has a DI entry for the decision.
