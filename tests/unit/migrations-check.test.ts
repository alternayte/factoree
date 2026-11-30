// docs/specs/migration-expand-contract.md. checks/migrations.sh reads SQL and Prisma schemas with
// awk; these cases pin what it allows and refuses, in a throwaway git repository with its own tags.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = join(process.cwd(), "checks", "migrations.sh");

const schema = (runFields: string): string => `
datasource db {
  provider = "postgresql"
}

model Run {
  id     String @id
${runFields}
  steps  Step[]
  @@map("Run")
}

model Step {
  id    String @id
  runId String
  run   Run    @relation(fields: [runId], references: [id])
  label String? @map("step_label") @ignore
  @@map("run_step")
}

model Legacy {
  id String @id
  @@ignore
}

enum Colour {
  RED
}
`;

let repo: string;

function git(...args: string[]): void {
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", ...args],
    { cwd: repo, stdio: "ignore" },
  );
}

function release(tag: string, runFields: string): void {
  writeFileSync(join(repo, "prisma", "schema.prisma"), schema(runFields));
  git("add", "-A");
  git("commit", "-m", tag, "--allow-empty");
  git("tag", tag);
}

function migration(sql: string): { code: number | null; out: string } {
  const dir = join(repo, "prisma", "migrations", "20990101000000_change");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "migration.sql"), sql);
  const result = spawnSync("bash", [join(repo, "checks", "migrations.sh")], { cwd: repo, encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "migrations-check-"));
  mkdirSync(join(repo, "checks"));
  mkdirSync(join(repo, "prisma", "migrations", "20200101000000_init"), { recursive: true });
  copyFileSync(script, join(repo, "checks", "migrations.sh"));
  writeFileSync(join(repo, "prisma", "migrations", "20200101000000_init", "migration.sql"), 'CREATE TABLE "Run" ("id" TEXT);\n');
  git("init", "-q");
  release("v0.25.0", '  foo    String?\n  done   String');
  release("v0.25.1", '  foo    String? @ignore\n  done   String');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("checks/migrations.sh on an unreleased migration", () => {
  it("refuses a column drop with no marker and names the file, the line and the marker", () => {
    const { code, out } = migration('-- AlterTable\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(1);
    expect(out).toContain('prisma/migrations/20990101000000_change/migration.sql:2: ALTER TABLE "Run" DROP COLUMN "foo"');
    expect(out).toContain("-- contract: Run.foo unused since vX.Y.Z");
  });

  it("allows a column drop whose marker names a release that marks the field @ignore", () => {
    const { code } = migration('-- contract: Run.foo unused since v0.25.1\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(0);
  });

  it("refuses a marker whose release still has the field without @ignore", () => {
    const { code, out } = migration('-- contract: Run.foo unused since v0.25.0\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(1);
    expect(out).toContain("release v0.25.0 still has the field of Run.foo without @ignore");
  });

  it("refuses a marker whose claim the latest release no longer holds", () => {
    release("v0.25.2", '  foo    String?\n  done   String');
    const { code, out } = migration('-- contract: Run.foo unused since v0.25.1\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(1);
    expect(out).toContain("release v0.25.2 still has the field of Run.foo without @ignore");
  });

  it("refuses a marker that names no tag", () => {
    const { code, out } = migration('-- contract: Run.foo unused since v9.9.9\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(1);
    expect(out).toContain("tag v9.9.9 does not exist");
  });

  it("checks each action of a multi-action ALTER TABLE on its own line", () => {
    const { code, out } = migration(
      '-- contract: Run.foo unused since v0.25.1\nALTER TABLE "Run" DROP COLUMN "foo",\nADD COLUMN "x" TEXT,\nDROP COLUMN "done";\n',
    );
    expect(code).toBe(1);
    expect(out).toContain('migration.sql:4: ALTER TABLE "Run" DROP COLUMN "done"');
    expect(out).not.toContain(":2:");
  });

  it("refuses ADD COLUMN NOT NULL with no default and allows it with a default", () => {
    expect(migration('ALTER TABLE "Run" ADD COLUMN "bar" TEXT NOT NULL;\n').code).toBe(1);
    expect(migration("ALTER TABLE \"Run\" ADD COLUMN \"bar\" TEXT NOT NULL DEFAULT '';\n").code).toBe(0);
  });

  it("allows an index rename and a constraint rename", () => {
    expect(migration('ALTER INDEX "a" RENAME TO "b";\nALTER TABLE "Run" RENAME CONSTRAINT "c" TO "d";\n').code).toBe(0);
  });

  it("maps @@map and @map names and proves a table marker by @@ignore", () => {
    expect(migration('-- contract: run_step.step_label unused since v0.25.1\nALTER TABLE "run_step" RENAME COLUMN "step_label" TO "l";\n').code).toBe(0);
    expect(migration('-- contract: Legacy unused since v0.25.1\nDROP TABLE "Legacy";\n').code).toBe(0);
    const step = migration('-- contract: run_step unused since v0.25.1\nDROP TABLE "public"."run_step";\n');
    expect(step.code).toBe(1);
    expect(step.out).toContain("still has a model that maps to table run_step without @@ignore");
  });

  it("refuses a type rename while the release still has the enum", () => {
    const { code, out } = migration('-- contract: Colour unused since v0.25.1\nALTER TYPE "Colour" RENAME TO "Colour_old";\n');
    expect(code).toBe(1);
    expect(out).toContain("still has an enum that maps to type Colour");
  });

  it("refuses an enum value rename with no marker and proves its marker by the release's values", () => {
    const unmarked = migration("ALTER TYPE \"Colour\" RENAME VALUE 'RED' TO 'CRIMSON';\n");
    expect(unmarked.code).toBe(1);
    expect(unmarked.out).toContain("-- contract: Colour.RED unused since vX.Y.Z");
    const stillUsed = migration("-- contract: Colour.RED unused since v0.25.1\nALTER TYPE \"Colour\" RENAME VALUE 'RED' TO 'CRIMSON';\n");
    expect(stillUsed.code).toBe(1);
    expect(stillUsed.out).toContain("still has the value RED in the enum that maps to type Colour");
    expect(migration("-- contract: Colour.GREEN unused since v0.25.1\nALTER TYPE \"Colour\" RENAME VALUE 'GREEN' TO 'G';\n").code).toBe(0);
  });

  it("refuses a type drop with no marker and while the release still has the enum", () => {
    const unmarked = migration('DROP TYPE "Colour";\n');
    expect(unmarked.code).toBe(1);
    expect(unmarked.out).toContain("-- contract: Colour unused since vX.Y.Z");
    expect(migration('-- contract: Colour unused since v0.25.1\nDROP TYPE IF EXISTS "Colour";\n').out).toContain(
      "still has an enum that maps to type Colour",
    );
    expect(migration('-- contract: Shade unused since v0.25.1\nDROP TYPE "Shade";\n').code).toBe(0);
  });

  it("proves SET NOT NULL by a required field", () => {
    expect(migration('-- contract: Run.done written since v0.25.1\nALTER TABLE "Run" ALTER COLUMN "done" SET NOT NULL;\n').code).toBe(0);
    const optional = migration('-- contract: Run.foo written since v0.25.1\nALTER TABLE "Run" ALTER COLUMN "foo" SET NOT NULL;\n');
    expect(optional.code).toBe(1);
    expect(optional.out).toContain("marks the field of Run.foo @ignore");
    expect(migration('-- contract: Run.done unused since v0.25.1\nALTER TABLE "Run" ALTER COLUMN "done" SET NOT NULL;\n').code).toBe(1);
  });

  it("reads statements in a DO block and skips comments and string literals", () => {
    const sql =
      "-- ALTER TABLE \"Run\" DROP COLUMN \"foo\";\n/* DROP TABLE \"Run\"; */\n" +
      "INSERT INTO \"Run\" VALUES ('a; DROP TABLE \"Run\";');\n" +
      'DO $$ BEGIN\n  ALTER TABLE "Run" DROP COLUMN "done";\nEND $$;\n';
    const { code, out } = migration(sql);
    expect(code).toBe(1);
    expect(out).toContain('migration.sql:5: ALTER TABLE "Run" DROP COLUMN "done"');
    expect(out.match(/breaks the pods/g)).toHaveLength(1);
  });

  it("refuses a contract comment of the wrong form", () => {
    const { code, out } = migration('-- contract: Run.foo unused since 0.25.1\nALTER TABLE "Run" DROP COLUMN "foo";\n');
    expect(code).toBe(1);
    expect(out).toContain("is not a contract marker");
  });

  it("does not read a released migration", () => {
    mkdirSync(join(repo, "prisma", "migrations", "20990101000000_change"), { recursive: true });
    writeFileSync(join(repo, "prisma", "migrations", "20990101000000_change", "migration.sql"), 'ALTER TABLE "Run" DROP COLUMN "done";\n');
    release("v0.26.0", '  done   String');
    const result = spawnSync("bash", [join(repo, "checks", "migrations.sh")], { cwd: repo, encoding: "utf8" });
    expect(result.status).toBe(0);
  });
});
