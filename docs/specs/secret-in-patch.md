# Secret in patch

Amends `docs/factoree-sdd.md` §42, §44, §46, §47 and §60, `docs/specs/draft-of-failed-run.md`, `docs/specs/pr-feedback-loop.md` (the PR follow-up push), `docs/specs/repository-setup-and-services.md` (the setup pull request) and DI-9.5. Issue #131.

## What it does
Factoree refuses to publish a patch that adds a secret. The scan runs on the worker, on the patch bytes, right after each capture and again before each push. It looks for every secret value that Factoree holds for the run, and for every string in a known credential format that the repository did not already hold at the base SHA. A hit is a repair finding that names the file, the line and the secret name, never the value. A hit that survives the last repair ends the run as SECRET_IN_PATCH, and Factoree pushes nothing.

## Decisions
- The scan runs on the worker, on the captured patch bytes, after each `capturePatch` of a run — the secret values never leave the worker, and the check sprite never sees them.
- The scan reads only the added lines of the patch and the new content of each binary file. The worker reads a binary file's new bytes from the sandbox as base64, as DI-9.4 carries the patch — a removed line or an unchanged file is not the run's defect.
- The known values are a named set that the worker builds per run: the product secrets by name, the host credentials, the runner credential of each role, and the GitHub tokens Factoree minted for the run. It does not read the `Redactor` — the worker has one install-wide `Redactor` (`src/bin/worker.ts`), and it holds values from every product with no names.
- A known value counts when it has 8 characters or more — a shorter value matches ordinary text, and `registerProjectSecrets` already warns below 8.
- The scan matches each known value as plain text, URL-encoded, and base64-encoded at each of the three byte offsets — an agent that encodes a `.env` line puts the value at any offset of the base64 text.
- A string that matches a pattern of `src/domain/security/credential-formats.ts` and is not a known value blocks the patch exactly as a known value does, unless the same string is in the repository at the base SHA. Factoree checks the base with `git grep -F` under the trusted git binary in the sandbox that holds the patch — Factoree pushes as a GitHub App, GitHub push protection for users does not cover App pushes, and repository push protection is off by default for organization repositories, so a pushed key has leaked even on a draft.
- The base-SHA check sends only format strings that the patch already put in that sandbox — no known value reaches a sandbox.
- A hit is a repair finding of the implementer: file, line, and the secret name, or "credential format <name>" for a format hit. It spends the repair budget — the implementer wrote the file.
- A format-hit finding says: "This string has the format of a real credential. Factoree does not push it. If the test needs a fake key, build it at runtime, for example by joining its parts, and do not write it as one literal." — the implementer cannot tell a fake key from a real one, so the finding gives the one fix that always passes.
- A hit that survives the last repair ends the run with the new failure reason SECRET_IN_PATCH in the new category SECURITY of `CATEGORY_BY_REASON` — the next human action is to check and rotate a credential, which no failed test asks.
- The publishing activity runs the same scan on the exact bytes it is about to push, in the trusted checkout of DI-9.6, and refuses with SECRET_IN_PATCH — the last gate is trusted code on the worker after every agent.
- A PR follow-up commit passes the same scan before its push. A hit after its last repair ends that run SECRET_IN_PATCH and pushes nothing — it pushes to a branch that is already public to the repository's readers.
- A failed-run draft passes the same scan. A draft with a hit is not published, and the failure post says that the patch holds a secret, with file and line — the draft path skips the other checks.
- A setup run passes the same scan on its patch before its pull request. A hit fails the setup part with the reason in the setup report — the setup agent writes `.factoree/compose.yaml`, where a key is easy to paste.
- The finding, the run event, the setup report and the failure post pass through the `Redactor`, and a format hit shows only its first 4 characters — the report of a leak must not repeat it.
- The patch stays unredacted, as DI-9.5 says — the scan refuses and never rewrites, because a rewritten patch does not apply and its hash does not match.
- The proof pack gets one line: "No secret that Factoree holds and no new credential-format string is in the patch."

## Out
- Entropy heuristics and third-party scanners.
- A scan of the repository history or of files the run did not change.
- Secrets in screenshots, videos and traces.
- Redaction or rewriting of the patch.
- An allow list for a format string. The implementer builds the fake key at runtime.
- Turning on GitHub push protection for the repository.

## How I know it works
- A run whose implementer writes a marked test secret into `.env.test` gets a repair finding that names `.env.test`, the line and the secret name. The proof pack, the run page and the run events hold no copy of the value.
- The same with the value base64-encoded inside a base64 `.env` blob in a fixture.
- A run that spends its repairs on it ends SECRET_IN_PATCH in the category SECURITY. "Publish as draft" on that run publishes nothing, and the post names the file and line.
- A patch that removes a line holding the value passes.
- A patch that adds `ghp_` plus 36 characters that Factoree does not hold gets the format finding with the runtime-key text. The implementer joins the key at runtime in the repair, and the run publishes.
- A patch that moves an existing `sk-` fixture string, which is in the repository at the base SHA, to a new file passes.
- A workflow test puts a secret value in the patch between the checks and publication. The publishing activity refuses with SECRET_IN_PATCH, and no branch is pushed.
- `just verify` passes.
