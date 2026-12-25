import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { gateSaysoAnswers } from "~/activities/sayso-answers.js";
import { parseSaysoAnswers } from "~/domain/runs/implementer-result.js";

const root = mkdtempSync(join(tmpdir(), "factoree-answers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** docs/specs/sayso-integration.md, DI-21.675. An answer counts only with a reason and lines that exist. */
it("takes an answer with a reason and real lines, and refuses every other one with its problem", { timeout: 30_000 }, async () => {
  const sandbox = new LocalProcessSandbox({ rootDirectory: root });
  const ref = await sandbox.create({ runId: "run-1", tenantId: "tenant-1", productId: "product-1" });
  const path = join(ref.workspacePath, "primary");
  mkdirSync(join(path, "src"), { recursive: true });
  execFileSync("git", ["-C", path, "init", "-q"]);
  writeFileSync(join(path, "src/a [1].ts"), "one\ntwo");
  writeFileSync(join(path, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(path, "ignored.txt"), "x\n");
  symlinkSync("/etc/hosts", join(path, "link"));

  const answer = (finding: string, fields: object) => ({ finding, reason: "The guard holds.", citations: [{ path: "src/a [1].ts", line: 2 }], ...fields });
  const text = JSON.stringify({
    missingHosts: "malformed",
    saysoAnswers: [
      answer("s-1", {}),
      answer("S-1", { reason: "A second answer." }),
      answer("S-2", { citations: [{ path: "src/a [1].ts", line: 3 }] }),
      answer("S-3", { citations: [] }),
      answer("S-4", { reason: " " }),
      answer("S-5", { citations: [{ path: "../outside", line: 1 }] }),
      answer("S-6", { citations: [{ path: "link", line: 1 }] }),
      answer("S-7", { citations: [{ path: "ignored.txt", line: 1 }] }),
      answer("S-8", { citations: "src/a.ts:1" }),
      answer("S-99", {}),
      42,
    ],
  });
  const gated = await gateSaysoAnswers(sandbox, ref, {
    answers: parseSaysoAnswers(text),
    contestable: ["S-1", "S-2", "S-3", "S-4", "S-5", "S-6", "S-7", "S-8"].map((finding) => ({ finding })),
    primaryPath: path,
    targets: [],
    redact: (value) => value,
  });

  expect(gated.taken).toEqual([{ finding: "S-1", reason: "The guard holds.", citations: [{ path: "src/a [1].ts", line: 2 }] }]);
  expect(Object.fromEntries(gated.refused.map(({ finding, problem }) => [finding, problem]))).toEqual({
    "S-2": '"src/a [1].ts:3" is after the last line of the file, which is 2',
    "S-3": "it cites no path and line",
    "S-4": "it has no reason",
    "S-5": '"../outside:1" is no path of a file from the root of the repository',
    "S-6": '"link:1" does not exist in the repository',
    "S-7": '"ignored.txt:1" does not exist in the repository',
    "S-8": "it has no reason",
    "S-99": "it is not a finding that you may answer",
  });
});
