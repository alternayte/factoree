import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CIPHER_COLUMNS } from "~/persistence/prisma/key-rotation.prisma.js";

/**
 * docs/specs/operations-and-key-rotation.md. Every field of prisma/schema.prisma whose name ends
 * in `Cipher` holds a credential under the master key, so `factoree rotate-key` must re-encrypt it.
 * A cipher column added later without rotation code fails here.
 */
const schemaCipherColumns = (): string[] => {
  const columns: string[] = [];
  let model: string | null = null;
  for (const line of readFileSync("prisma/schema.prisma", "utf8").split("\n")) {
    const opened = /^model\s+(\w+)\s*\{/.exec(line);
    if (opened) {
      model = opened[1]!;
      continue;
    }
    if (line.startsWith("}")) {
      model = null;
      continue;
    }
    const field = /^\s+(\w+Cipher)\s/.exec(line);
    if (model !== null && field) columns.push(`${model}.${field[1]!}`);
  }
  return columns.sort();
};

describe("factoree rotate-key", () => {
  it("covers every cipher column of the schema, and no other", () => {
    const covered = Object.entries(CIPHER_COLUMNS)
      .flatMap(([model, fields]) => fields.map((field) => `${model}.${field}`))
      .sort();
    const inSchema = schemaCipherColumns();
    expect(inSchema.length).toBeGreaterThan(0);
    expect(covered).toEqual(inSchema);
  });
});
