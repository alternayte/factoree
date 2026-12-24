import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Command, Sandbox } from "~/domain/runs/sandbox.js";
import { withFrozenChecks, withFrozenTestFile } from "~/domain/validation/frozen-check.js";
import { buildValidationContract } from "~/domain/validation/validation-contract-builder.js";
import { parseValidationPlan, ValidationPlanInvalidError } from "~/domain/validation/validation-plan.js";
import { signatureOf } from "~/domain/validation/fault-signals.js";

const ref = { id: "s", adapter: "local", workspacePath: "/" };
const entry = { kind: "browser", steps: [{ action: "goto", path: "/settings" }, { action: "press", selector: "#name", key: "Enter" }], failOnFault: true };
const { contract } = buildValidationContract({
  runId: "run-1",
  workItem: "FAC-1",
  goal: "g",
  humanAssertions: [],
  acceptanceCriteria: [
    { id: "AC-R1", statement: "The title shows.", source: "ticket", method: "browser" },
    { id: "AC-E1", statement: "The reproduction passes.", source: "Factoree", method: "browser", check: { repository: "acme/web", entry, testFile: null } },
  ],
});
const own = { assertionId: "VAL-UI-001", kind: "browser", steps: [{ action: "goto", path: "/" }, { action: "expectVisible", selector: "h1" }] };
const weaker = { assertionId: "VAL-UI-002", kind: "browser", steps: [{ action: "goto", path: "/" }, { action: "expectVisible", selector: "body" }] };

describe("a frozen check (qa-sweep.md)", () => {
  it("replaces what the validator wrote for its assertion, and joins a plan that leaves it out", () => {
    for (const entries of [[own, weaker], [own]]) {
      const plan = parseValidationPlan(withFrozenChecks(JSON.stringify({ version: 1, entries }), contract), contract);
      expect(plan.entries).toEqual([own, { ...entry, assertionId: "VAL-UI-002" }]);
    }
  });

  it("names its repository in a change set", () => {
    const rules = { targets: [{ repository: "acme/web", accounts: [] }, { repository: "acme/api", accounts: [] }], setServer: null };
    const text = withFrozenChecks(JSON.stringify({ version: 1, entries: [{ ...own, target: "acme/web" }] }), contract, rules);
    expect(parseValidationPlan(text, contract, [], rules).entries[1]).toMatchObject({ target: "acme/web" });
  });

  it("is the only entry that may fail on a fault", () => {
    const text = JSON.stringify({ version: 1, entries: [{ ...own, failOnFault: true }] });
    expect(() => parseValidationPlan(text, contract)).toThrow(ValidationPlanInvalidError);
  });

  it("reads the same fault with another id as one signature", () => {
    const of = (id: string) => signatureOf({ kind: "page_error", route: `/orders/${id}`, message: `TypeError: order ${id} has no total` });
    expect(of("17")).toBe(of("2041"));
    expect(signatureOf({ kind: "server_error", route: "/a", method: "GET", status: 500 })).not.toBe(signatureOf({ kind: "server_error", route: "/a", method: "GET", status: 503 }));
  });
});

describe("the frozen test file", () => {
  const sandbox = {
    exec: (_: unknown, command: Command) =>
      new Promise((resolve) => {
        execFile(command.file, command.args ?? [], { cwd: command.cwd ?? "/" }, (error, stdout, stderr) =>
          resolve({ exitCode: error === null ? 0 : typeof error.code === "number" ? error.code : 1, stdout, stderr, timedOut: false, durationMs: 0 }),
        );
      }),
    writeFile: (_: unknown, target: string, content: string) => writeFile(target, content),
  } as unknown as Sandbox;
  const testFile = { path: "tests/new/cart.test.js", content: "frozen" };

  it("stands during the check only, and the file of the patch comes back", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factoree-frozen-"));
    const target = path.join(root, testFile.path);
    expect(await withFrozenTestFile(sandbox, ref, root, testFile, () => readFile(target, "utf8"))).toEqual({ ran: "frozen" });
    expect(await readdir(path.dirname(target))).toEqual([]);
    await writeFile(target, "from the patch");
    await expect(withFrozenTestFile(sandbox, ref, root, testFile, () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
    expect(await readFile(target, "utf8")).toBe("from the patch");
    // A worker that stopped during the check left the file of the patch under its kept name.
    await writeFile(`${target}.factoree-kept`, "from the patch");
    await writeFile(target, "frozen");
    await withFrozenTestFile(sandbox, ref, root, testFile, () => Promise.resolve());
    expect(await readFile(target, "utf8")).toBe("from the patch");
  });

  it("never follows a link out of the repository", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "factoree-frozen-"));
    const outside = await mkdtemp(path.join(tmpdir(), "factoree-outside-"));
    await mkdir(path.join(root, "tests"));
    await symlink(outside, path.join(root, "tests", "new"));
    expect(await withFrozenTestFile(sandbox, ref, root, testFile, () => Promise.resolve())).toHaveProperty("problem");
    expect(await readdir(outside)).toEqual([]);
  });
});
