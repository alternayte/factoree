import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerRetroRoutes, retroDetailSchema, type RetroRouteDependencies } from "~/http/admin/retro.routes.js";
import type { RetroDetail } from "~/persistence/prisma/retro.prisma.js";

const TENANT = { id: "t1", linearWorkspaceId: "ws-1", name: "Acme" };

const DETAIL: RetroDetail = {
  id: "r1",
  tenantId: "t1",
  workflowId: "retro-t1-1",
  trigger: "manual",
  status: "succeeded",
  windowStart: null,
  windowEnd: new Date("2026-11-30T00:00:00Z"),
  promptVersion: "retro-1",
  productIds: ["p1"],
  costUsd: 0.5,
  findingCount: 1,
  failureMessage: null,
  events: [{ kind: "signal_skipped", productId: "p1", message: "no signal", at: null }],
  startedAt: new Date("2026-11-30T00:00:00Z"),
  endedAt: new Date("2026-11-30T00:10:00Z"),
  sessions: [],
  findings: [
    {
      id: "f1",
      retroId: "r1",
      testReviewId: null,
      patch: null,
      productId: "p1",
      productName: "Shop",
      kind: "factory",
      title: "Cache the install",
      description: "The install repeats.",
      runIds: [],
      signalResultIds: [],
      webResultIds: ["w1"],
      repositories: [],
      status: "proposed",
      duplicateOfId: null,
      duplicateOfRetroId: null,
      linearIssueIdentifier: null,
      linearIssueUrl: null,
      decidedBy: null,
      decidedAt: null,
      createdAt: new Date("2026-11-30T00:09:00Z"),
      runVersionRange: null,
    },
  ],
  signalResults: [],
  webResults: [{ id: "w1", productId: "p1", kind: "page", query: null, url: "https://example.com/a", title: "A", publishedDate: null, bytes: 10 }],
};

describe("retro routes (docs/specs/retro-agent.md)", () => {
  it("answers GET /admin/retros/:id with every field of retroDetailSchema (GitHub issue 179)", async () => {
    const app = Fastify();
    registerRetroRoutes(app, {
      tenants: { findByWorkspace: (id: string) => Promise.resolve(id === "ws-1" ? TENANT : null) },
      retros: { detail: (_tenantId: string, id: string) => Promise.resolve(id === "r1" ? DETAIL : null) },
      publicUrl: "https://factoree.example",
    } as unknown as RetroRouteDependencies);
    const response = await app.inject({ method: "GET", url: "/admin/retros/r1?linearWorkspaceId=ws-1" });
    expect(response.statusCode).toBe(200);
    // The serializer does not check the response schema, so the test parses the body with it.
    const parsed = retroDetailSchema.strict().safeParse(response.json());
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(parsed.data?.webResults.map((result) => result.id)).toEqual(["w1"]);
    expect(parsed.data?.firstVersionedRelease).toBe("0.35.0");
  });
});
