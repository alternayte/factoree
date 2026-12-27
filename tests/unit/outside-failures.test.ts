import { describe, expect, it } from "vitest";
import { gateOutsideFailures } from "~/domain/refinement/outside-failures.js";

// docs/specs/outside-failures.md. A failed test must never leave the repair on an agent's word.
describe("gateOutsideFailures", () => {
  const checks = [{ key: "check-1", name: "preview", output: "building\n##[error]Port 3000  was refused\n##[error]Process completed with exit code 1." }];

  it("takes a check whose output holds the quote", () => {
    expect(gateOutsideFailures([{ key: "check-1", quote: "port 3000 was refused" }], checks)).toEqual([{ key: "check-1", name: "preview", quote: "port 3000 was refused" }]);
  });

  it.each([
    ["a quote that the output does not hold", "check-1", "the disk of the host is full"],
    ["the exit code line", "check-1", "##[error]Process completed with exit code 1."],
    ["a quote too short to name a cause", "check-1", "refused"],
    ["a check that did not fail", "check-9", "port 3000 was refused"],
  ])("refuses %s", (_case, key, quote) => {
    expect(gateOutsideFailures([{ key, quote }], checks)).toEqual([]);
  });
});
