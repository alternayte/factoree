# Migration expand and contract

Amends SDD §12 and §53, `docs/specs/release-0-1-0.md` (the decision on `checks/migrations.sh` and `scripts/upgrade-test.sh`), DI-15.06 and DI-15.07.

## What it does
A release only adds to the database schema. The previous release keeps running on the new schema for the whole rolling upgrade, because the Helm `migrate` pre-upgrade Job runs before the old API and worker pods stop. `checks/migrations.sh` fails when a migration that is not yet released drops, renames or tightens a column, a table or a type, unless the migration states that the previous release no longer uses it. A developer removes a column across two releases and renames a column across three.

## Decisions
- A migration that is not in the latest `v*.*.*` release tag is unreleased. The check reads only unreleased migrations. — The released migrations already ran, and four of them (`20261102120000`, `20261109100000`, `20261111100000`, `20261122100000`) and `20261224100000_review_apps` hold drops that no install can undo.
- The check fails on an unreleased statement with `DROP COLUMN`, `DROP TABLE`, `DROP TYPE`, `RENAME COLUMN`, `RENAME TO` (`ALTER TYPE ... RENAME TO` included), `ALTER TYPE ... RENAME VALUE` or `SET NOT NULL`. — Each one breaks a query of the old pods, and Prisma selects every scalar column of a model by default. An old pod reads and writes the old enum value as it does the old column.
- The check also fails on `ADD COLUMN ... NOT NULL` with no `DEFAULT`. — An insert of an old pod names no value for the new column and fails.
- `ALTER INDEX ... RENAME TO` passes. — No query of the old pods names an index.
- A contract marker allows one statement. It is a SQL comment in the same migration file: `-- contract: <Table>.<column> unused since vX.Y.Z` for a drop or a rename, `-- contract: <Table> unused since vX.Y.Z` for a table or a type, `-- contract: <Type>.<value> unused since vX.Y.Z` for an enum value rename, and `-- contract: <Table>.<column> written since vX.Y.Z` for `SET NOT NULL`. — The marker states the claim that makes the statement safe, next to the statement.
- The check proves the marker. The tag `vX.Y.Z` exists, and its `prisma/schema.prisma` marks the field `@ignore` or has no such field, or its enum has no such value (for "unused"), or marks the field required (for "written"). The check maps `@map` and `@@map` names to the SQL names. — A marker is a claim, and git holds the schema of each release exactly.
- A column leaves the Prisma client in release N: its field becomes optional and gets `@ignore` in `prisma/schema.prisma`. Release N+1 removes the field, and its migration drops the column with a marker. — `@ignore` keeps the column in the schema, so Prisma generates no drop and the `prisma migrate diff` of `scripts/upgrade-test.sh` stays empty.
- A table leaves the client the same way with `@@ignore` on its model. — The same rule covers a model.
- A rename takes three releases. Release N adds the new column, writes both columns and reads the new one with the old one as fallback. Release N+1 backfills the new column and marks the old field `@ignore`. Release N+2 drops the old column with a marker. — The pods of each previous release still find every column they read.
- `SET NOT NULL` takes two releases. Release N writes the column on every insert and update and backfills it. Release N+1 sets `NOT NULL` with a "written since" marker. — The old pods of release N already write the column.
- The rule goes into `checks/migrations.sh`, not into a new script. — It already finds the latest release tag and the released set, and it already runs first in `just verify`, in the CI job `migrations` and in the release workflow.
- With no release tag, the new rule passes as the old rule does. — DI-15.06 still holds for a fresh fork.
- A failure names the file, the line, the statement and the marker it needs. — The developer fixes it without reading the script.
- This spec holds the rule for release authors, next to the migration decision of `docs/specs/release-0-1-0.md`. — One place states how a schema change ships.

## Out
- A test that runs the previous release's code against the new schema.
- Rewriting the released migrations that already drop or rename.
- Online data backfills outside a migration.
- Changes to the Helm hook order or a second migrate step after the rollout.

## How I know it works
- An unreleased migration with `ALTER TABLE "Run" DROP COLUMN "foo";` and no marker makes `./checks/migrations.sh` exit 1 and name the file and line. The CI job `migrations` fails on that branch.
- The same migration with `-- contract: Run.foo unused since v0.25.1`, where `v0.25.1` has `foo` with `@ignore`, passes.
- The same marker where `v0.25.1` still has `foo` without `@ignore` fails and says why.
- An unreleased `ADD COLUMN "bar" TEXT NOT NULL` with no default fails. With `DEFAULT ''` it passes.
- An unreleased `ALTER INDEX "a" RENAME TO "b"` passes.
- On the current tree, `./checks/migrations.sh` passes, because every migration with a drop is released.
- `just upgrade-test` passes on a branch where a field carries `@ignore` and its column still exists.
- `just verify` passes.
