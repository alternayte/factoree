# The restore drill

The record of the drills of docs/specs/operations-and-key-rotation.md. https://factoree-docs.pages.dev/operate/back-up-and-restore/ gives the steps.

## Local drill, 2026-12-01

This drill ran on one developer machine. It used no real install, no real Linear and no real GitHub. It proves the backup and restore commands of that page and the rotation on a restored install. It does not prove what an open run, a PR workflow or a sandbox lease does after a restore.

Setup:

- The image `factoree:ops-drill`, built from the branch `feat/operations-and-key-rotation` with `docker build -f deploy/docker/Dockerfile`.
- Install A: the Compose project `factoree-ops-a` from `deploy/compose/compose.yml`, with its own volume.
- Install B: the Compose project `factoree-ops-b`, with a new, empty volume. It stands for the clean machine.
- A script in the image wrote the state that setup and a Linear sign-in leave: install settings with GitHub and Linear credentials, a Kiln provider with a key, a Linear installation with tokens, a product with one secret, one run in `IMPLEMENTING` with no Temporal workflow, one screenshot artifact with no open token, a user with a Linear account, a browser session and an API key. No Linear sign-in is possible on a local install, so the script minted the API key through better-auth.

Observed:

| Step | Result |
|---|---|
| A: `GET /admin/runs` with the API key | 200, one run in `IMPLEMENTING`. |
| A: stop the API, the worker, the Temporal UI and Temporal; `pg_dump -Fc` of the three databases | `factoree.dump` 174 KB, `temporal.dump` 57 KB, `temporal_visibility.dump` 34 KB. |
| B: PostgreSQL alone, create the Temporal databases, `pg_restore` of the three dumps | Each restore exited 0. |
| B: `docker compose up -d` | `migrate` printed `No pending migrations to apply.` The API, the worker and Temporal became healthy. |
| B: `GET /admin/me`, `GET /admin/runs`, `GET /admin/sandbox-providers` with the API key | 200 each. The run shows `IMPLEMENTING`. The provider list decrypted the Kiln key. With no key, 401. |
| B: `POST /admin/runs/<id>/stop` on the run | 409 `the workflow of the run is not running`. The run stays `IMPLEMENTING`. The drill run never had a workflow, so this is the case of a Temporal dump older than the `factoree` dump. |
| B: new key in `FACTOREE_MASTER_KEY`, old key in `FACTOREE_MASTER_KEY_PREVIOUS`, roll | The provider list answered 200. The open link of the screenshot answered 503 (token accepted, no object store in the drill). A wrong token answered 404. |
| B: `docker compose run --rm --no-deps api rotate-key` | Exit 0. 9 cells re-encrypted in 4 tables, 1 open token filled, 1 session deleted, 1 account cleared, `12 change(s) in total`. |
| B: `rotate-key` again | Every count 0, `0 change(s) in total`. |
| B: old key removed, roll | `GET /admin/me`, `/admin/runs` and `/admin/sandbox-providers` with the API key from before the rotation answered 200. The open link from before the rotation answered 503 (token accepted). `auth_session` held 0 rows. The Kiln key column starts `v2.<new key id>.`. |
| B: only the old key in `FACTOREE_MASTER_KEY`, roll the API | The API did not become healthy. Its log: `no configured master key opens this credential: it was encrypted under key id 6f0be50b, and the configured key ids are bc4f531f.` |

## Live drill

The live drill needs a second machine and a real install, with one run and one pull request open at dump time. It records what each open run, each PR workflow and each sandbox lease did after the restore, and the PostgreSQL growth per run and the worker memory of that install. It is the hand-run row of this spec in `live-matrix.md`, and it has not run.
