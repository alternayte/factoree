// The setup runs of the demo repositories: how each one got its .factoree/config.yaml, what each setup
// proved, the app changes it asked for, and the warm snapshots that the runs fork from.
import type { SetupReport } from "~/domain/setup/setup-report.js";
import { setupWorkflowId, type RepositorySetupRecord, type RepositorySetupStatus } from "~/domain/setup/repository-setup.js";
import { PrismaAppChangeIssueStore } from "~/persistence/prisma/app-change-issue.prisma.js";
import { PrismaRepositorySetupStore } from "~/persistence/prisma/repository-setup.prisma.js";
import { PrismaWarmSnapshotStore } from "~/persistence/prisma/warm-snapshot.prisma.js";
import { DAY, HOUR, MINUTE, SECOND, ago, at } from "../clock.js";
import { INSTALLATIONS } from "../github-stub.js";
import { sha256, uuid } from "../ids.js";
import type { DemoProduct, Products } from "./products.js";
import { issueUrl, usageOf } from "./runs.js";
import type { World } from "./world.js";

interface SetupPlan {
  id: string;
  product: DemoProduct;
  repository: string;
  start: Date;
  status: RepositorySetupStatus;
  pullRequest?: number;
  /** The seconds of the agent session, of the proof and of the warm proof. */
  seconds?: { agent: number; proof: number; warmProof: number };
  costUsd?: number;
  turns?: number;
  warm?: boolean;
  report?: SetupReport;
  failure?: string;
  skippedFrom?: string;
  issues?: Array<{ identifier: string; change: string; outcome: "merged" | "not_merged" | null }>;
}

const passed = (kind: SetupReport["parts"][number]["kind"], name: string, source?: string): SetupReport["parts"][number] => ({ kind, name, passed: true, reason: null, ...(source === undefined ? {} : { source }) });

const ANTHOLOGY: SetupReport = {
  parts: [
    passed("bootstrap", "bootstrap", ".factoree/mise.toml"),
    passed("verify", "build", "Anthology.slnx"),
    passed("verify", "test", "README.md"),
    passed("verify", "web", "src/Anthology/ClientApp/package.json"),
    passed("services", "services", "docker-compose.yml"),
    passed("preview", "preview", "README.md"),
    passed("account", "member"),
    passed("test-report", "test-report"),
  ],
  observedHosts: ["api.nuget.org", "auth.docker.io", "builds.dotnet.microsoft.com", "mise.jdx.dev", "nodejs.org", "registry-1.docker.io", "registry.npmjs.org"],
  deniedHosts: [],
  egressRecorded: true,
  fakes: [
    { service: "tmdb", name: "The Movie Database" },
    { service: "openlibrary", name: "Open Library" },
  ],
  appChanges: [],
  warmProof: "passed",
  resources: { peakMemoryMb: 2_870, peakDiskMb: 9_140, memoryMb: 4_096, diskMb: 20_480 },
  commitFormat: { subject: "{type}: {subject}", source: "the last 50 commits" },
};
const COVER_CHANGE = "Read the base URL of the cover images from Catalog:CoverBaseUrl. The code in OpenLibraryCovers.cs fixes it, so a fake cannot answer.";

const SHOP_WEB: SetupReport = {
  parts: [
    passed("bootstrap", "bootstrap", "package.json"),
    passed("verify", "lint", ".github/workflows/ci.yml"),
    passed("verify", "typecheck", ".github/workflows/ci.yml"),
    passed("verify", "unit", ".github/workflows/ci.yml"),
    {
      kind: "verify",
      name: "visual",
      passed: false,
      reason: "it exited with code 1",
      logTail: "Error: browserType.launch: Executable doesn't exist at /ms-playwright/chromium-1208/chrome-linux/chrome\n  12 passed, 31 failed (48.2s)",
      source: ".github/workflows/visual.yml",
    },
    passed("services", "services", ".factoree/compose.yaml"),
    passed("preview", "preview", "package.json"),
    passed("account", "customer"),
    { kind: "account", name: "business-customer", passed: false, reason: "the page after the sign-in did not show nav [data-company]" },
    passed("probe", "cart-events"),
    passed("coverage", "coverage", "vitest.config.ts"),
    passed("test-report", "test-report"),
  ],
  observedHosts: ["fonts.gstatic.com", "npm.acme.example", "registry.acme.example", "registry.npmjs.org"],
  deniedHosts: ["telemetry.nextjs.org", "cdn.playwright.dev"],
  credentialHosts: ["npm.acme.example", "registry.acme.example"],
  egressRecorded: true,
  fakes: [
    { service: "payment-gateway", name: "Payment gateway" },
    { service: "geo", name: "Address lookup" },
  ],
  appChanges: [
    "Read the URL of the payment gateway from PAYMENT_GATEWAY_URL. src/checkout/gateway.ts fixes it, so the fake payment gateway gets no request.",
    "Add a health path to the server, such as /healthz. The start page needs 40 seconds on a new sandbox, and Factoree waits for it.",
  ],
  warmProof: "passed",
  resources: { peakMemoryMb: 3_610, peakDiskMb: 7_420, memoryMb: 4_096, diskMb: 20_480 },
  registryMappings: [{ kind: "url", source: "https://nexus.corp.acme.example/repository/npm/", target: "https://npm.acme.example/acme/", files: 2 }],
  commitFormat: { subject: "{issue}: {subject}", source: "CONTRIBUTING.md" },
};

const simple = (names: string[], hosts: string[], fakes: SetupReport["fakes"]): SetupReport => ({
  parts: [passed("bootstrap", "bootstrap"), ...names.map((name) => passed("verify", name, "package.json")), passed("services", "services", "docker-compose.yml"), passed("preview", "preview")],
  observedHosts: hosts,
  deniedHosts: [],
  egressRecorded: true,
  fakes,
  appChanges: [],
  warmProof: "passed",
});

const plansOf = ({ anthology, shop, payments }: Products): SetupPlan[] => [
  {
    ...{ id: "anthology-1", product: anthology, repository: "alternayte/anthology", start: ago(60 * DAY), status: "failed", seconds: { agent: 1_412, proof: 331, warmProof: 0 }, costUsd: 0.31, turns: 58, warm: false },
    failure: "The bootstrap failed: dotnet restore could not reach ci.dot.net. The host is not on the allow list of the product.",
  },
  {
    ...{ id: "anthology-2", product: anthology, repository: "alternayte/anthology", start: ago(60 * DAY - 55 * MINUTE), status: "merged", pullRequest: 9, seconds: { agent: 1_728, proof: 402, warmProof: 96 }, costUsd: 0.38, turns: 71, warm: false },
    report: {
      ...ANTHOLOGY,
      parts: ANTHOLOGY.parts.map((part) => (part.kind === "account" ? { ...part, passed: false, reason: "the sign-in form answered 500, because the seed creates no user" } : part)),
      appChanges: [COVER_CHANGE, "Create one member in the seed when SEED_MEMBER is set. Without it nobody can sign in to a new database."],
    },
    issues: [
      { identifier: "FAC-19", change: COVER_CHANGE, outcome: "merged" },
      { identifier: "FAC-20", change: "Create one member in the seed when SEED_MEMBER is set. Without it nobody can sign in to a new database.", outcome: "merged" },
    ],
  },
  { id: "anthology-3", product: anthology, repository: "alternayte/anthology", start: ago(52 * DAY), status: "merged", pullRequest: 11, seconds: { agent: 604, proof: 288, warmProof: 74 }, costUsd: 0.14, turns: 26, warm: true, report: ANTHOLOGY },
  { id: "anthology-4", product: anthology, repository: "alternayte/anthology", start: ago(21 * DAY), status: "unchanged", seconds: { agent: 233, proof: 271, warmProof: 71 }, costUsd: 0.06, turns: 11, warm: true, report: ANTHOLOGY },
  { id: "anthology-5", product: anthology, repository: "alternayte/anthology", start: ago(20 * DAY + 22 * HOUR), status: "unchanged", report: ANTHOLOGY, skippedFrom: "anthology-4" },
  {
    ...{ id: "shop-web-1", product: shop, repository: "acme/shop-web", start: ago(57 * DAY), status: "merged", pullRequest: 388, seconds: { agent: 1_515, proof: 512, warmProof: 88 }, costUsd: 5.12, turns: 64, warm: false },
    report: { ...SHOP_WEB, parts: SHOP_WEB.parts.filter((part) => part.name !== "cart-events" && part.name !== "business-customer") },
    issues: [{ identifier: "SHOP-58", change: SHOP_WEB.appChanges[0]!, outcome: "not_merged" }],
  },
  { id: "shop-web-2", product: shop, repository: "acme/shop-web", start: ago(4 * HOUR + 12 * MINUTE), status: "partial", pullRequest: 566, seconds: { agent: 918, proof: 447, warmProof: 81 }, costUsd: 2.96, turns: 37, warm: true, report: SHOP_WEB },
  {
    ...{ id: "shop-api-1", product: shop, repository: "acme/shop-api", start: ago(57 * DAY - 2 * HOUR), status: "merged", pullRequest: 301, seconds: { agent: 1_104, proof: 366, warmProof: 69 }, costUsd: 3.84, turns: 45, warm: false },
    report: simple(["lint", "unit", "integration"], ["npm.acme.example", "registry.npmjs.org"], [{ service: "search", name: "Search index" }]),
  },
  {
    ...{ id: "payments-1", product: payments, repository: "acme/payments", start: ago(43 * DAY), status: "merged", pullRequest: 142, seconds: { agent: 1_322, proof: 391, warmProof: 77 }, costUsd: 4.41, turns: 52, warm: false },
    report: simple(["lint", "unit", "contract"], ["registry.npmjs.org"], [{ service: "bank", name: "Bank transfer service" }]),
  },
];

export const setupIdOf = (id: string): string => uuid(`setup-${id}`);

export const seedSetups = async (world: World, products: Products): Promise<void> => {
  const { prisma, tenantId } = world;
  const setups = new PrismaRepositorySetupStore(prisma);
  const issues = new PrismaAppChangeIssueStore(prisma);
  for (const plan of plansOf(products)) {
    const installation = plan.repository.startsWith("acme/") ? INSTALLATIONS.acme : INSTALLATIONS.alternayte;
    const { agent, proof, warmProof } = plan.seconds ?? { agent: 0, proof: 0, warmProof: 0 };
    const end = new Date(plan.start.getTime() + (plan.skippedFrom === undefined ? agent + proof + warmProof + 41 : 6) * SECOND);
    const row = await at(plan.start, () =>
      setups.create({ tenantId, productId: plan.product.id, repositoryFullName: plan.repository, githubInstallationId: String(installation.id), workflowId: setupWorkflowId(tenantId, plan.repository) }),
    );
    const id = setupIdOf(plan.id);
    await prisma.repositorySetup.update({ where: { id: row.id }, data: { id } });
    const model = plan.product.runner === "claude" ? "claude-opus-5-6" : "deepseek/deepseek-v4-pro";
    const patch: Partial<RepositorySetupRecord> = {
      status: plan.status,
      endedAt: end,
      temporalRunId: uuid(`setup-run-${plan.id}`),
      inputKey: sha256(plan.skippedFrom ?? plan.id),
      pullRequestUrl: plan.pullRequest === undefined ? null : `https://github.com/${plan.repository}/pull/${plan.pullRequest}`,
      report: plan.report ?? null,
      failureMessage: plan.failure ?? null,
      skippedFromSetupId: plan.skippedFrom === undefined ? null : setupIdOf(plan.skippedFrom),
      warm: plan.warm ?? null,
      proofMs: proof === 0 ? null : proof * SECOND,
      warmProofMs: warmProof === 0 ? null : warmProof * SECOND,
    };
    if (agent > 0 && plan.costUsd !== undefined) {
      const usage = usageOf(model, plan.costUsd);
      patch.sessionUsage = {
        ...{ runner: plan.product.runner, model, effort: "high", outcome: "finished", durationMs: agent * SECOND, costUsd: plan.costUsd, turns: plan.turns ?? null },
        tokens: usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
        ...{ longestTurnMs: 64 * SECOND, modelMs: Math.round(agent * 0.61) * SECOND, toolMs: Math.round(agent * 0.33) * SECOND },
      };
    }
    await setups.update(id, patch);
    await prisma.setupStatusChange.createMany({
      data: [
        { tenantId, setupId: id, fromStatus: null, toStatus: "queued", createdAt: plan.start },
        { tenantId, setupId: id, fromStatus: "queued", toStatus: "running", createdAt: new Date(plan.start.getTime() + 2 * SECOND) },
        { tenantId, setupId: id, fromStatus: "running", toStatus: plan.status === "merged" ? "proposed" : plan.status, createdAt: end },
        ...(plan.status === "merged" ? [{ tenantId, setupId: id, fromStatus: "proposed", toStatus: "merged", createdAt: new Date(end.getTime() + 34 * MINUTE) }] : []),
      ],
    });
    for (const issue of plan.issues ?? []) {
      const { id: issueRow } = await at(new Date(end.getTime() + 35 * MINUTE), () =>
        issues.create({
          ...{ tenantId, productId: plan.product.id, setupId: id, repositoryFullName: plan.repository, changes: [issue.change] },
          ...{ linearIssueId: uuid(`issue-${issue.identifier}`), linearIssueIdentifier: issue.identifier, linearIssueUrl: issueUrl(issue.identifier) },
        }),
      );
      if (issue.outcome !== null) await issues.setOutcome(issueRow, issue.outcome, new Date(end.getTime() + 6 * HOUR));
    }
  }

  const snapshots = new PrismaWarmSnapshotStore(prisma);
  for (const [repository, age] of [["alternayte/anthology", 20 * DAY], ["acme/shop-web", 3 * HOUR], ["acme/shop-api", 11 * DAY], ["acme/payments", 9 * DAY]] as const) {
    await at(ago(age), () =>
      snapshots.save({
        ...{ tenantId, adapter: "kiln", repositoryUrl: `https://github.com/${repository}`, template: `factoree-${sha256("sandbox-image").slice(0, 12)}-2cpu-4096mb-20gb` },
        ...{ bootstrapKey: sha256(`${repository}-bootstrap`), warmCommandExitCode: null, snapshotId: `snap-${sha256(repository).slice(0, 12)}` },
      }),
    );
  }
};
