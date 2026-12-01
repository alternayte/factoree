# Operations

This document tells the operator of a Factoree install what to back up, how to restore, how to rotate the master key, and what to size. `docs/specs/operations-and-key-rotation.md` is the spec. The commands use the Docker Compose install of the README. A Helm install uses the same steps with the commands in "With Helm".

## What to back up

Back up these five items. Together they hold all the state of an install.

| Item | What it holds |
|---|---|
| The `factoree` database | Every Factoree record: tenants, products, runs, pull requests, settings and the stored credentials as cipher text. |
| The `temporal` database | The Temporal history of every open and recent workflow. |
| The `temporal_visibility` database | The Temporal workflow list. |
| The object store bucket, or the evidence directory | The screenshots, videos, traces and kept transcripts. Install settings names the bucket. The evidence directory is `FACTOREE_EVIDENCE_LOCAL_ROOT` of the worker, and only a test install uses it. Evidence in the Linear store lives in Linear. |
| The master key | `FACTOREE_MASTER_KEY`. Without it, no stored credential opens. |

Keep the master key apart from the dumps. A person with the dumps and the key has every stored credential.

## Back up

Take the three dumps at one moment. Dumps from different moments disagree on which runs are open.

1. Stop the API, the worker and Temporal:

   ```sh
   docker compose stop api worker temporal-ui temporal
   ```

   The Temporal server fires timers with no worker. Stop it too, so that the `temporal` dump and the `factoree` dump show the same moment.

2. Dump the three databases:

   ```sh
   mkdir -p backup
   for db in factoree temporal temporal_visibility; do
     docker compose exec -T postgres pg_dump -U factoree -Fc "$db" > "backup/$db.dump"
   done
   ```

3. Start the install again:

   ```sh
   docker compose up -d
   ```

4. Copy the object store bucket with the tool of your provider, for example `aws s3 sync s3://<bucket> backup/bucket`. The bucket only grows, so you can copy it while Factoree runs.
5. Store `FACTOREE_MASTER_KEY` from `.env` in your password manager or secret store, apart from the dumps.

## Restore

The supported restore puts the `factoree` database and the Temporal databases back from one moment. Do the steps on a clean machine.

1. Copy `compose.yml` from the README install. Write `.env` with the same `FACTOREE_MASTER_KEY` and `FACTOREE_PUBLIC_URL`, and with `FACTOREE_IMAGE` set to the release that took the dumps.
2. Start PostgreSQL alone:

   ```sh
   docker compose up -d --wait postgres
   ```

3. Create the two Temporal databases. The PostgreSQL image already created `factoree`:

   ```sh
   docker compose exec -T postgres psql -U factoree -c "CREATE DATABASE temporal" -c "CREATE DATABASE temporal_visibility"
   ```

4. Restore the three dumps:

   ```sh
   for db in factoree temporal temporal_visibility; do
     docker compose exec -T postgres pg_restore -U factoree -d "$db" --no-owner --exit-on-error < "backup/$db.dump"
   done
   ```

5. Start the install:

   ```sh
   docker compose up -d
   ```

   The `migrate` service prints `No pending migrations to apply.` when the image is the release of the dumps. The Temporal server keeps the restored schema.

6. Copy the bucket back to the object store, or point Install settings at the old bucket.
7. Check the install with an API key from before the dump:

   ```sh
   curl -s -H "Authorization: Bearer <key>" "<FACTOREE_PUBLIC_URL>/admin/runs?linearWorkspaceId=<workspace>"
   ```

8. End each open run by hand. GitHub and Linear moved on after the dump, and only a person can judge each open run. For each run that the Runs page shows as open:
   - Stop it with `POST /admin/runs/<id>/stop`, or with Stop on the run page.
   - Close its pull request on GitHub, or keep the pull request and merge it by hand.

   The stop route answers 409 `the workflow of the run is not running` when the Temporal history has no running workflow for the run. That happens only when the Temporal dump is older than the `factoree` dump. Take the dumps again, from one moment.

### With Helm

The chart uses your PostgreSQL and your Temporal service, so the database commands run against them.

- Stop: `kubectl scale deploy/factoree-api deploy/factoree-worker --replicas=0`, then stop your Temporal frontend, history and matching services.
- Dump: `pg_dump -Fc "$URL" > factoree.dump` for each of the three databases, with the URL of each.
- Restore: `pg_restore --no-owner --exit-on-error -d "$URL" factoree.dump` for each database, then `helm upgrade` with the same `image.tag`, then scale the API and the worker back up.

The release name `factoree` gives the deployments `factoree-api` and `factoree-worker`. Another release name changes the prefix.

## Rotate the master key

`factoree rotate-key` re-encrypts every stored credential from the old key to the new key in one transaction. It reads the new key from `FACTOREE_MASTER_KEY` and the old key from `FACTOREE_MASTER_KEY_PREVIOUS`. It prints one row count per table and column and never a value. While `FACTOREE_MASTER_KEY_PREVIOUS` is set, the API and the worker read each credential with the new key first and the old key second. Do the steps in this order, so that no pod meets a row it cannot read.

1. Generate a new key: `openssl rand -hex 32`.
2. In `.env`, set `FACTOREE_MASTER_KEY` to the new key and add `FACTOREE_MASTER_KEY_PREVIOUS` with the old key. Roll the API and the worker:

   ```sh
   docker compose up -d api worker
   ```

3. Run the rotation:

   ```sh
   docker compose run --rm --no-deps api rotate-key
   ```

   The command exits 0 with the counts. It exits 78 when a key is missing or both keys are equal. It exits 1 and changes no row when a credential opens under neither key, and the message names the table, the column, the row and each key id. It also exits 1 and changes no row when no letter case of the old key matches the screenshot and video links that Factoree posted before 0.29.0.

4. Run it again. It prints `0 change(s) in total`.
5. Remove `FACTOREE_MASTER_KEY_PREVIOUS` from `.env`. Roll the API and the worker again:

   ```sh
   docker compose up -d api worker
   ```

6. Store the new key apart from the dumps. Delete the old key.

What the rotation changes:

- Every browser session ends. Each person signs in with Linear again. The rotation deletes every `auth_session` row and clears the sign-in tokens of each `auth_account` row, because the cookie secret derives from the master key.
- API keys keep working. Factoree stores the SHA-256 of an API key with no secret.
- Screenshot and video links in Linear and on pull requests keep working. A link from before 0.29.0 carries the HMAC of the old key text, and the rotation stores that token on the artifact. A newer link carries a random token.
- The HMAC of a link from before 0.29.0 depends on the letter case of the old key text. The rotation reads the links that Factoree posted, which the evidence rows hold, and uses the case form of `FACTOREE_MASTER_KEY_PREVIOUS` (as given, lower case or upper case) that matches every one. When no form matches, the rotation stops with no row changed and names the number of links. Then `FACTOREE_MASTER_KEY_PREVIOUS` is not the key that signed them.
- The rotation does not change the GitHub App key or the Linear secrets. Change them at the provider and in Install settings.

A credential that no configured key opens fails with the key id of the row and the key id of each configured key. A key id is the first 8 hex characters of the SHA-256 of the key. Compute the id of a key with:

```sh
printf '%s' "<key>" | xxd -r -p | shasum -a 256 | cut -c1-8
```

### With Helm

Put the old key in the master key Secret under a second key, for example `previous`, and the new key under `key`. Set `masterKey.previousKey=previous` and run `helm upgrade`. Run `kubectl exec deploy/factoree-api -- factoree rotate-key`. Then set `masterKey.previousKey=""`, remove `previous` from the Secret, and run `helm upgrade` again.

## What to size

| Item | Measured value | Where it comes from |
|---|---|---|
| API memory, idle | 153 to 199 MiB | `docker stats` of the local drill below, with no run. |
| Worker memory, idle | 266 to 331 MiB | `docker stats` of the local drill below, with no run. |
| Temporal server memory, idle | 93 to 106 MiB | The same drill. |
| PostgreSQL memory, idle | 125 to 134 MiB | The same drill. |
| `factoree` database, empty install | 11 MB | `pg_database_size` in the same drill. |
| `temporal` and `temporal_visibility`, empty | 9 MB each | The same drill. |
| PostgreSQL growth per run | Not measured | Needs a real install with real runs. |
| Worker memory during runs | Not measured | Needs a real install with real runs. |

The idle values set a floor and are no sizing guide for a busy install. The drill install ran no agent, no sandbox and no workflow. The growth per run and the worker peak come from the hand-run row of the restore drill in `docs/build/live-matrix.md`.

## The restore drill

### Local drill, 2026-12-01

This drill ran on one developer machine. It used no real install, no real Linear and no real GitHub. It proves the backup and restore commands of this document and the rotation on a restored install. It does not prove what an open run, a PR workflow or a sandbox lease does after a restore.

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

### Live drill

The live drill needs a second machine and a real install, with one run and one pull request open at dump time. It records what each open run, each PR workflow and each sandbox lease did after the restore, and the PostgreSQL growth per run and the worker memory of that install. It is the hand-run row of this spec in `docs/build/live-matrix.md`, and it has not run.
