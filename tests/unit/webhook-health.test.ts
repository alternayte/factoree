import { describe, expect, it } from "vitest";
import { linearSilent } from "~/domain/webhooks/webhook-health.js";

/** DI-21.267. Linear silence counts from the later of the last delivery and the start of the recording. */
describe("linearSilent", () => {
  const now = new Date("2026-12-01T12:00:00.000Z");
  const hoursAgo = (hours: number): Date => new Date(now.getTime() - hours * 60 * 60_000);

  it("is not silent when no delivery arrived and the recording started 1 hour ago", () => {
    expect(linearSilent({ lastAcceptedAt: null, recordingSince: hoursAgo(1) }, now)).toBe(false);
  });

  it("is silent when no delivery arrived and the recording started 25 hours ago", () => {
    expect(linearSilent({ lastAcceptedAt: null, recordingSince: hoursAgo(25) }, now)).toBe(true);
  });

  it("is silent when the last delivery is 25 hours old", () => {
    expect(linearSilent({ lastAcceptedAt: hoursAgo(25), recordingSince: hoursAgo(48) }, now)).toBe(true);
  });
});
