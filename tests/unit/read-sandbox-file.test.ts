import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { readSandboxFile } from "~/domain/runs/read-sandbox-file.js";
import type { Sandbox } from "~/domain/runs/sandbox.js";

// Kiln fails a command that prints more than 8 MiB, so a `cat` of a large report threw there.
describe("readSandboxFile (DI-21.564)", () => {
  let root = "";
  afterEach(async () => rm(root, { recursive: true, force: true }));

  it("reads a file larger than one command may print byte for byte, and refuses one over the cap", async () => {
    root = await mkdtemp(join(tmpdir(), "read-sandbox-file-"));
    const local = new LocalProcessSandbox({ rootDirectory: root });
    const ref = await local.create({ runId: "run", tenantId: "tenant", productId: "product" });
    const sandbox = {
      exec: async (...args: Parameters<Sandbox["exec"]>) => {
        const result = await local.exec(...args);
        if (result.stdout.length > 8 * 1024 * 1024) throw new Error("the command wrote more than Kiln keeps");
        return result;
      },
    } as unknown as Sandbox;
    const path = join(ref.workspacePath, "report.xml");
    // Three bytes per character, so a chunk ends inside one.
    const text = `x${"€".repeat(3_200_000)}\n`;
    await writeFile(path, text);
    const file = await readSandboxFile(sandbox, ref, path);
    expect(file.kind === "text" && file.text === text).toBe(true);
    expect(await readSandboxFile(sandbox, ref, path, 1_000)).toEqual({ kind: "too_large", bytes: 9_600_002 });
    expect(await readSandboxFile(sandbox, ref, `${path}.none`)).toEqual({ kind: "missing" });
    await writeFile(path, "");
    expect(await readSandboxFile(sandbox, ref, path)).toEqual({ kind: "text", text: "" });
  });
});
