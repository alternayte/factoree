# Operations and key rotation

Amends SDD §12 (deployment model) and §30 (credentials), `docs/specs/release-0-1-0.md` (image commands, README install section), `docs/specs/s3-object-store.md` (open link token), DI-14.49 and DI-21.236.

## What it does
An operator changes the master key with `factoree rotate-key`. The API and the worker read the credentials during the roll of the pods with no failed read. Screenshot and video links in Linear and on pull requests keep working after the rotation. `docs/operations.md` tells the operator what to back up, how to restore, how to rotate the key, and what to size. A restore drill on the compose install proves the restore steps, and its result is in that document.

## Decisions
- `factoree rotate-key` is a new image command. It reads the new key from `FACTOREE_MASTER_KEY` and the old key from `FACTOREE_MASTER_KEY_PREVIOUS`. — The two names match the two-key read below.
- The command re-encrypts every cipher column in one transaction. It prints the row count per table and column, and never a value. — A partial rotation leaves rows that no single key reads.
- The cipher columns today are 12 in 4 tables: `LinearInstallation` (2), `SandboxProvider` (1), `ProductSecret` (1) and `InstallSettings` (8). — The build starts from the schema, not from a list in prose.
- New cipher text is `v2.<key id>.<iv>.<tag>.<body>`. The key id is the first 8 hex characters of the SHA-256 of the key. Decrypt reads `v1` and `v2`. — The command skips rows already under the new key, so a second run changes nothing, and an error can name the key.
- While `FACTOREE_MASTER_KEY_PREVIOUS` is set, the API and the worker decrypt with the new key first and the old key second. — The pods roll with no window in which a row is unreadable.
- A read that no configured key opens fails with the key id of the row and the key id of each configured key. — "Wrong key" without an id sends the operator to guess.
- A unit test reads `prisma/schema.prisma`, lists every field whose name ends in `Cipher`, and fails when `rotate-key` does not cover one. — A cipher column added later cannot be forgotten.
- `stored_artifact` gets an `open_token` column. A new artifact gets 32 random bytes in base64url. — An open link stops depending on the master key.
- `rotate-key` fills each empty `open_token` with the HMAC token that the old key gives (DI-21.236), in the same transaction. — Every open link posted before the rotation keeps working.
- `/artifacts/<id>/<token>` compares the token with `open_token` in constant time. Only a row with no `open_token` falls back to the HMAC under the current key. — An install that never rotated keeps its old links with no backfill.
- `rotate-key` deletes every `auth_session` row and clears `accessToken`, `refreshToken` and `idToken` of every `auth_account` row. — The better-auth secret derives from the master key, so the cookies and the encrypted sign-in tokens die anyway, and Factoree reads those tokens only at sign-in.
- API keys keep working after a rotation. — better-auth stores the SHA-256 of an API key with no secret. An integration test makes a key, rotates, and calls the admin API with the key.
- `docs/operations.md` lists what to back up: the `factoree` database, the `temporal` and `temporal_visibility` databases, the object store bucket or the evidence directory, and the master key, kept apart from the dumps. — These are every place that holds install state.
- The document dumps the three databases with `pg_dump` while the API and the worker are stopped. — Dumps from different moments disagree on which runs are open.
- The supported restore puts the `factoree` database and the Temporal databases back from one moment, then the operator ends each open run by hand with `POST /admin/runs/:id/stop` and closes its pull request or keeps it. — GitHub and Linear moved on after the dump, and only a human can judge each open run.
- The restore drill takes the dumps with one run and one pull request open, restores them on a clean machine, and records what each open run, each PR workflow and each sandbox lease did. The result goes into `docs/operations.md`. — The document states observed behaviour, not a guess.
- The restore drill is a hand-run row of `docs/build/live-matrix.md`. — It needs a second machine and a real install, which no automated scenario has.
- The document states what to size: PostgreSQL growth per run and worker memory, from the drill install. — An operator sizes from measured numbers.
- The README links `docs/operations.md` from the install section, and its version pin example names the current release. — The README example still names 0.6.14.

## Out
- An external key service such as Vault or a cloud KMS.
- Automatic backups made by Factoree.
- High availability of PostgreSQL or Temporal.
- Rotation of the GitHub App key or the Linear secrets. The operator changes them at the provider and in Install settings.
- A `factoree reconcile` command.

## How I know it works
- On a copy of the home install, `rotate-key` reports each table and column. A FAC run then passes, and the sandbox provider test in Install settings passes.
- A second `rotate-key` run reports 0 rows changed.
- The API started with only the old key after the rotation fails to read a credential and names both key ids.
- A screenshot link posted before the rotation still opens. A screenshot of a run after the rotation opens.
- An API key made before the rotation still calls `GET /admin/runs`. A browser session made before it goes to `/sign-in`.
- A new `fooCipher` field with no rotation code fails `just verify`.
- An operator with only `docs/operations.md`, the dumps and the key restores the compose install on a clean machine and signs in.
