import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SYSTEM_PACKAGE_NAME, SYSTEM_PACKAGES_MAX } from "~/domain/runs/system-packages.js";

const HELPER = path.resolve(import.meta.dirname, "../../sandbox/factoree-system-packages");

const run = (args: string[]): { status: number | null; stderr: string } => {
  const result = spawnSync("sh", [HELPER, ...args], { encoding: "utf8" });
  return { status: result.status, stderr: result.stderr };
};

// docs/specs/system-packages.md. The helper refuses before it reads dpkg or apt, so this runs anywhere.
describe("sandbox/factoree-system-packages", () => {
  it("refuses every name the config schema refuses", () => {
    for (const name of ["--allow-unauthenticated", "-o", "jq=1.6", "./tool.deb", "/tmp/tool.deb", "Jq", "j", "jq sqlite3", "jq;id", "$(id)", "x".repeat(101)]) {
      expect(SYSTEM_PACKAGE_NAME.test(name), name).toBe(false);
      expect(run([name]), name).toMatchObject({ status: 64 });
    }
  });

  it("refuses no name and more names than the schema allows", () => {
    expect(run([]).status).toBe(64);
    expect(run(Array.from({ length: SYSTEM_PACKAGES_MAX + 1 }, (_, index) => `pkg${String(index)}`)).status).toBe(64);
  });
});
