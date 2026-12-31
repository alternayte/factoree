import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createQaSweepActivities, type QaSweepActivityDependencies } from "~/activities/qa-sweep.activities.js";
import { GitRepositoryReader } from "~/adapters/github/git-repository-reader.js";
import { LocalProcessSandbox } from "~/adapters/sandbox/local/local-process-sandbox.js";
import { qaSandboxRunId } from "~/domain/qa-sweep/qa-sweep.js";
import { withFindingCriterion } from "~/domain/qa-sweep/replay.js";
import { SandboxManager } from "~/domain/runs/sandbox-manager.js";
import type { SandboxCreateInput, SandboxRef } from "~/domain/runs/sandbox.js";
import type { FactoreePrismaClient } from "~/persistence/prisma/client.js";
import { PrismaProductRegistry } from "~/persistence/prisma/product-registry.prisma.js";
import { PrismaQaSweepStore } from "~/persistence/prisma/qa-sweep.prisma.js";
import { PrismaBackgroundLeases, PrismaSandboxLeaseStore } from "~/persistence/prisma/sandbox-lease.prisma.js";
import { createLogger } from "~/telemetry/logger.js";
import { Redactor } from "~/telemetry/redaction.js";
import { MemorySecretStore } from "../support/memory-secret-store.js";
import { seedTenantProjectAndRun, withDatabase } from "./support/database.js";

/** `/save` always answers 500, and `/sometimes` in every second start of the app. */
const app = (port: number, starts: string): string => `
const fs = require("fs");
fs.appendFileSync(${JSON.stringify(starts)}, "x");
const start = fs.readFileSync(${JSON.stringify(starts)}, "utf8").length;
require("http").createServer((request, response) => {
  const broken = request.url === "/save" || (request.url === "/sometimes" && start % 2 === 0);
  response.statusCode = broken ? 500 : 200;
  response.end(request.url === "/members" ? "ana" : "ok");
}).listen(${String(port)});
`;

let root: string;
let port: number;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=fixture@factoree.test", "-c", "user.name=fixture", ...args], { cwd, encoding: "utf8" }).trim();
const originOf = (name: string): string => join(root, "acme", `${name}.git`);
const commit = (name: string, files: Record<string, string>): string => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(originOf(name), path)), { recursive: true });
    writeFileSync(join(originOf(name), path), text);
  }
  git(originOf(name), "add", "-A");
  git(originOf(name), "commit", "-q", "-m", "change");
  return git(originOf(name), "rev-parse", "HEAD");
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "factoree-qa-sweep-"));
  port = await new Promise<number>((resolve) => {
    const server = createServer().listen(0, () => {
      const { port: free } = server.address() as { port: number };
      server.close(() => resolve(free));
    });
  });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Keeps a lease per sandbox, as the settings sandbox does. */
class LeasedSandbox extends LocalProcessSandbox {
  constructor(private readonly prisma: FactoreePrismaClient, rootDirectory: string) {
    super({ rootDirectory });
  }
  override async create(input: SandboxCreateInput): Promise<SandboxRef> {
    const ref = await super.create(input);
    await this.prisma.sandboxLease.create({ data: { adapter: ref.adapter, runId: input.runId, sandboxId: ref.id } });
    return ref;
  }
  override async destroy(ref: SandboxRef): Promise<void> {
    await super.destroy(ref);
    await this.prisma.sandboxLease.deleteMany({ where: { sandboxId: ref.id } });
  }
}

const get = (path: string, expectBodyContains: string | null = null) => ({ kind: "http", requests: [{ method: "GET", path, headers: {}, body: null, expectStatus: 200, expectBodyContains }] });
const fault = (title: string, path = "/save") => ({ kind: "fault", title, description: "The page breaks. The key is hunter2-secret.", entry: get(path) });

let repositories = 0;

const setUp = async (prisma: FactoreePrismaClient, findings: (area: string) => object[]) => {
  const name = `shop-${String((repositories += 1))}`;
  mkdirSync(originOf(name), { recursive: true });
  git(root, "init", "-q", "--initial-branch=main", originOf(name));
  git(originOf(name), "config", "uploadpack.allowAnySHA1InWant", "true");
  const config = `version: 1
identity:
  product: fixture-product
  linear:
    teamKey: FIX
preview:
  enabled: true
  command: node server.js
  readyUrl: http://localhost:${String(port)}/
  timeoutSeconds: 20
verify:
  commands:
    - name: check
      run: "true"
`;
  const sha = commit(name, {
    ".factoree/config.yaml": config,
    "server.js": app(port, join(root, `${name}.starts`)),
    "README.md": "# Shop\n",
    "docs/teams.md": "A removed person\nleaves the list at once.\n",
    "src/cart.js": "// cart\n",
    "src/teams.js": "// teams\n",
  });
  const { tenantId, productId } = await seedTenantProjectAndRun(prisma);
  await prisma.product.update({ where: { id: productId }, data: { status: "active", defaultRunner: "claude" } });
  const repository = await prisma.repository.create({ data: { tenantId, productId, fullName: `acme/${name}`, githubInstallationId: "", configSha: "c", membership: "accepted" } });
  const plain = await prisma.repository.create({ data: { tenantId, productId, fullName: `acme/${name}-left-out`, githubInstallationId: "", configSha: "c", membership: "accepted" } });
  const store = new PrismaQaSweepStore(prisma);
  const redactor = new Redactor();
  redactor.addSecret("hunter2-secret");
  const secrets = new MemorySecretStore();
  await secrets.put(tenantId, productId, "ANTHROPIC_API_KEY", "sk-ant-test-value", { kind: "runner_credential" });
  const sandbox = new LeasedSandbox(prisma, mkdtempSync(join(root, "sandboxes-")));
  const products = new PrismaProductRegistry(prisma);
  const issues: Array<{ id: string; title: string; description: string; delegate: boolean; labels: string[] }> = [];
  const prompts: Array<{ role: string; prompt: string }> = [];
  let now = new Date();
  const areas = ["cart", "teams"].map((area) => ({ name: area, purpose: `Use the ${area}.`, routes: [`/${area}`], sourcePaths: [`src/${area}.js`] }));
  const activities = createQaSweepActivities({
    sweeps: store,
    leases: new PrismaBackgroundLeases(prisma),
    products,
    repositories: { findByFullName: () => Promise.resolve(repository), listByProduct: () => Promise.resolve([repository, plain]) },
    repositoryReader: new GitRepositoryReader(),
    repositoryBaseUrl: () => Promise.resolve(root),
    secrets,
    sandbox,
    sandboxManager: new SandboxManager({ sandbox, allowUnenforcedNetwork: true }),
    runners: {
      get: () => ({
        run: (input: { prompt: string; workingDirectory: string; role: string }) => {
          prompts.push({ role: input.role, prompt: input.prompt });
          const write = (file: string, value: object): void => writeFileSync(join(input.workingDirectory, "output", file), JSON.stringify(value));
          if (input.role === "mapper") write("result.json", { areas: [...areas, { ...areas[0], name: "ghost", sourcePaths: ["src/ghost.js"] }] });
          if (input.role === "refuter") write("result.json", { verdict: "real", reason: "The handler answers 500.", citations: [{ file: "server.js", line: 6 }, { file: "server.js", line: 600 }] });
          if (input.role === "explorer") {
            expect(readFileSync(join(input.workingDirectory, "docs", "docs", "teams.md"), "utf8")).toContain("removed person");
            findings(/- Name: (\w+)/.exec(input.prompt)![1]!).forEach((finding, index) => write(`finding-${String(index + 1)}.json`, finding));
          }
          return Promise.resolve({ completed: true, summary: "", outcome: "finished", usage: { costUsd: 0.5 } });
        },
      }),
    },
    modelCatalog: { current: () => Promise.resolve(null) },
    fetchImpl: async (url: string, init: { method: string }) => {
      const response = await fetch(url, { method: init.method });
      return { status: response.status, headers: {}, body: await response.text() };
    },
    probe: async (url: string) => {
      try {
        return { status: (await fetch(url)).status };
      } catch {
        return null;
      }
    },
    issueStatus: () => Promise.resolve({ read: () => Promise.resolve({ state: { type: "started" } }) }),
    issueText: () => Promise.resolve(null),
    linearIssues: () =>
      Promise.resolve({
        createIssue: (input: (typeof issues)[number]) => {
          issues.push(input);
          return Promise.resolve({ id: input.id, identifier: `FAC-${String(issues.length)}`, url: "https://linear.invalid/FAC" });
        },
      }),
    uploadFile: () => Promise.reject(new Error("no upload in this test")),
    publicUrl: "https://factoree.invalid",
    // The namespaces that hide the source need Linux.
    hideSource: () => Promise.resolve(sandbox),
    redactor,
    logger: createLogger({ level: "silent", redactor }),
    clock: () => now,
  } as unknown as QaSweepActivityDependencies);
  await store.saveSettings(tenantId, productId, { schedule: "off", weekday: 1, hour: 2, timeZone: "UTC", costCapUsd: 10, dailyIssueCap: 1, excludedRepositories: [plain.fullName] });

  /** One sweep from start to end, as the workflow runs it with one lane. */
  const sweep = async (): Promise<{ sweepId: string; explored: string[]; results: Array<string | null> }> => {
    const { sweepId } = (await activities.claimQaSweep({ tenantId, productId, trigger: "manual" }))!;
    const pending = (await activities.prepareQaSweep({ sweepId })).findingIds;
    const explored: string[] = [];
    for (;;) {
      const work = await activities.nextQaWork({ sweepId });
      if (work.kind === "none") break;
      if (work.kind === "wait") throw new Error("nothing runs beside this lane");
      if (work.kind === "map") {
        expect(await activities.mapQaAreas(work)).toBe("ended");
        continue;
      }
      explored.push((await store.session(work.sessionId)).area!.name);
      const found = await activities.exploreQaArea(work);
      if (found === "taken") throw new Error("no run takes a sandbox here");
      pending.push(...found.findingIds);
    }
    for (const findingId of pending) {
      let step = await activities.replayQaFinding({ sweepId, findingId });
      while (step === "again") step = await activities.replayQaFinding({ sweepId, findingId });
      if (step === "refute") await activities.refuteQaFinding((await activities.claimQaRefuter({ sweepId, findingId })) as { sessionId: string });
      await activities.createQaIssue({ findingId });
    }
    await activities.finishQaSweep({ sweepId, status: "finished", reason: null });
    const results = await Promise.all(pending.map(async (id) => (await store.finding(id))!.result));
    return { sweepId, explored, results };
  };
  return { tenantId, productId, name, sha, store, activities, products, sweep, issues, prompts, setNow: (at: Date) => (now = at) };
};

/** docs/specs/qa-sweep.md, with a real repository, a running app, a local sandbox and PostgreSQL. */
describe("the activities of a QA sweep", () => {
  it("takes a planted 500 to one delegated issue, and holds the next fault for the next day", async () => {
    await withDatabase(async (prisma) => {
      const run = await setUp(prisma, (area) =>
        area === "cart"
          ? [
              fault("The save breaks"),
              { kind: "expectation", title: "Ana stays", description: "Ana is in the list.", source: { kind: "doc", path: "docs/teams.md", quote: "A removed person leaves the list at once." }, entry: get("/members", "[]") },
              { kind: "expectation", title: "No source", description: "My opinion.", source: { kind: "doc", path: "docs/teams.md", quote: "The list must be blue and round." }, entry: get("/members", "[]") },
            ]
          : [fault("Another title for the same defect")],
      );
      const { tenantId, productId, store, activities, sweep, issues, prompts } = run;
      const first = await sweep();
      expect(first.explored).toEqual(["cart", "teams"]);
      expect(first.results).toEqual(["proven", "proven", "proven"]);

      // The same signature is one finding with one issue, and only a fault gets it from Factoree.
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ title: "The save breaks", delegate: true, labels: ["qa-sweep"] });
      expect(issues[0]!.description).toContain(`\`acme/${run.name}\``);
      expect(issues[0]!.description).not.toContain("hunter2-secret");
      const { findings } = await store.list(tenantId, { limit: 10, offset: 0 });
      expect(findings.map(({ title, kind, state, seen, verdict }) => [title, kind, state, seen, verdict]).toSorted()).toEqual([
        ["Ana stays", "expectation", "open", 1, "real"],
        ["The save breaks", "fault", "issue", 2, "real"],
      ]);
      const proven = findings.find((finding) => finding.kind === "fault")!;
      expect(proven.replays).toHaveLength(3);
      expect(proven.citations).toMatchObject([{ file: "server.js", line: 6 }]);

      // The mapper's area with no source file is gone, and the explorer learned nothing about the source.
      expect((await store.areas(tenantId, productId, true)).map((area) => area.name)).toEqual(["cart", "teams"]);
      expect(prompts.filter((entry) => entry.role === "explorer").map((entry) => entry.prompt).join("\n")).not.toContain("src/cart.js");
      const [view] = await store.sweeps(tenantId, productId, 1);
      expect(view).toMatchObject({ status: "finished", areas: ["cart", "teams"], findings: 3, costUsd: 2.5 });
      expect(view!.repositories.map((entry) => [entry.repositoryFullName, entry.reason])).toEqual([[`acme/${run.name}`, null], [`acme/${run.name}-left-out`, "An operator left this repository out."]]);
      expect((await run.products.findById(tenantId, productId))!.riskCaps).toMatchObject({ "qa-sweep": "L3" });
      expect(await prisma.sandboxLease.count()).toBe(0);

      // The run of the issue gets the exact check, which fails on the base until the fix merges.
      await prisma.run.updateMany({ where: { tenantId }, data: { linearIssueId: proven.id } });
      const { id: runId } = await prisma.run.findFirstOrThrow({ where: { tenantId } });
      const criterion = withFindingCriterion([], [], (await store.ofRun(runId))!)[0]!;
      expect(criterion).toMatchObject({ onBase: "fails", check: { entry: { ...get("/save"), failOnFault: true } } });

      // The cap of this day is used, so another fault waits for the next one.
      const waiting = await prisma.qaFinding.create({
        data: { ...(await prisma.qaFinding.findUniqueOrThrow({ where: { id: proven.id }, omit: { id: true, source: true, entry: true, replays: true, citations: true, recheckReplays: true } })), entry: get("/other"), replays: [], citations: [], signature: "other", state: "open", linearIssueId: null, linearIssueIdentifier: null, issueCreatedAt: null },
      });
      expect(await activities.createQaIssue({ findingId: waiting.id })).toBe("waiting");
      run.setNow(new Date(Date.now() + 24 * 60 * 60_000));
      expect(await activities.waitingQaIssues({ productId })).toEqual([waiting.id]);
      expect(await activities.createQaIssue({ findingId: waiting.id })).toBe("created");
    });
  }, 120_000);

  // docs/specs/qa-finding-recheck.md.
  it("repeats a waiting finding on the moved default branch before its issue", async () => {
    await withDatabase(async (prisma) => {
      const run = await setUp(prisma, (area) =>
        area === "cart"
          ? [fault("The save breaks"), { kind: "expectation", title: "Ana stays", description: "Ana is in the list.", source: { kind: "doc", path: "docs/teams.md", quote: "A removed person leaves the list at once." }, entry: get("/members", "[]") }]
          : [],
      );
      const { tenantId, name, sha, store, activities, sweep, issues } = run;
      await sweep();
      expect(issues).toHaveLength(1);
      const { findings } = await store.list(tenantId, { limit: 10, offset: 0 });
      const save = findings.find((finding) => finding.kind === "fault")!;
      const ana = findings.find((finding) => finding.kind === "expectation")!;
      const reopen = (id: string) => prisma.qaFinding.update({ where: { id }, data: { state: "open", linearIssueId: null, linearIssueIdentifier: null, linearIssueUrl: null, issueCreatedAt: null, delegated: false } });
      const recheck = async (findingId: string, owner: string): Promise<string> => {
        let step = await activities.recheckQaFinding({ findingId, owner });
        while (step === "again") step = await activities.recheckQaFinding({ findingId, owner });
        return step;
      };

      // Another commit that does not touch the defect: the issue names it, and the refuter keeps its own.
      const moved = commit(name, { "README.md": "# Shop, moved\n" });
      await reopen(save.id);
      expect(await activities.createQaIssue({ findingId: save.id, owner: "w1" })).toBe("recheck");
      expect(await activities.createQaIssue({ findingId: save.id, owner: "w2" })).toBe("none");
      expect(await store.dismiss(tenantId, save.id, "duplicate", "Ana", new Date())).toBe(false);
      expect(await recheck(save.id, "w1")).toBe("issue");
      expect(await activities.createQaIssue({ findingId: save.id, owner: "w1", checked: true })).toBe("created");
      expect(issues[1]!.description).toContain(`- Commit: \`${moved.slice(0, 12)}\``);
      expect(issues[1]!.description).toContain(`The refuter read the commit \`${sha.slice(0, 12)}\``);
      expect(await store.finding(save.id)).toMatchObject({ state: "issue", sha: moved, verdictSha: sha, recheckStartedAt: null });

      // The fix of the fault is on the branch: no issue, and the day has its place back.
      const server = readFileSync(join(originOf(name), "server.js"), "utf8");
      commit(name, { "server.js": server.replace('request.url === "/save" ||', "") });
      await reopen(save.id);
      expect(await activities.createQaIssue({ findingId: save.id, owner: "w1" })).toBe("recheck");
      expect(await recheck(save.id, "w1")).toBe("ended");
      expect(await store.finding(save.id)).toMatchObject({ state: "fixed", issueCreatedAt: null, recheckNote: expect.stringContaining("on main at") as string });
      expect(issues).toHaveLength(2);

      // A person asks for the expectation, which now breaks in another way: it waits for the person again.
      commit(name, { "server.js": server.replace('request.url === "/save" ||', 'request.url === "/members" ||') });
      expect(await store.requestRecheck(tenantId, ana.id, { by: "Ana", owner: "p1" }, new Date())).toBe(true);
      expect(await store.requestRecheck(tenantId, ana.id, { by: "Bo", owner: "p2" }, new Date())).toBe(false);
      expect(await activities.createQaIssue({ findingId: ana.id, owner: "p1", by: "Ana" })).toBe("recheck");
      expect(await recheck(ana.id, "p1")).toBe("ended");
      expect(await store.finding(ana.id)).toMatchObject({ state: "open", result: "proven", verdict: "unsure", recheckStartedAt: null });

      // The proof is at the head now, so the next request of the person creates the issue at once.
      expect(await store.requestRecheck(tenantId, ana.id, { by: "Ana", owner: "p1" }, new Date())).toBe(true);
      expect(await activities.createQaIssue({ findingId: ana.id, owner: "p1", by: "Ana" })).toBe("created");
      expect(await store.finding(ana.id)).toMatchObject({ state: "issue", issueCreatedBy: "Ana", delegated: true });

      // An app that does not start says nothing about the defect.
      const before = commit(name, { "server.js": server });
      await prisma.qaFinding.update({ where: { id: ana.id }, data: { sha: before } });
      commit(name, { "server.js": "process.exit(1);\n" });
      await reopen(ana.id);
      await store.requestRecheck(tenantId, ana.id, { by: "Ana", owner: "p1" }, new Date());
      expect(await activities.createQaIssue({ findingId: ana.id, owner: "p1", by: "Ana" })).toBe("recheck");
      expect(await recheck(ana.id, "p1")).toBe("ended");
      expect(await store.finding(ana.id)).toMatchObject({ state: "open", result: "proven", sha: before, recheckNote: expect.stringContaining("could not repeat the check on main") as string });
      expect(await prisma.sandboxLease.count()).toBe(0);

      // A re-check gets a slot only while it runs, and a run takes it. The reaper keeps its sandbox until it ends.
      const leases = new PrismaSandboxLeaseStore(prisma);
      const slot = { adapter: "kiln", runId: qaSandboxRunId(ana.id, "recheck-1"), maxLive: 1, memoryBudgetMb: null, memoryMb: 1024, fallbackMemoryMb: 1024 };
      expect(await leases.reserve(slot)).toMatchObject({ kind: "full" });
      await store.requestRecheck(tenantId, ana.id, { by: "Ana", owner: "p1" }, new Date());
      const lease = await leases.reserve(slot);
      if (lease.kind !== "granted") throw new Error(lease.kind);
      await leases.bind(lease.leaseId, "sandbox-1");
      expect(await leases.failedDestroys(10)).toEqual([]);
      expect(await leases.reserve({ ...slot, runId: "a-run" })).toMatchObject({ kind: "evict", victim: { sandboxId: "sandbox-1", tenantId } });
      expect(await store.recheckEvictions(ana.id)).toBe(1);
      await store.endRecheck(ana.id, "p1", null);
      expect(await leases.failedDestroys(10)).toEqual([{ adapter: "kiln", sandboxId: "sandbox-1" }]);
    });
  }, 180_000);

  it("explores an area once per commit, and shows no dismissed finding again", async () => {
    await withDatabase(async (prisma) => {
      const { tenantId, name, store, sweep, issues } = await setUp(prisma, (area) => (area === "cart" ? [fault("Sometimes", "/sometimes")] : []));
      expect(await sweep()).toMatchObject({ explored: ["cart", "teams"], results: ["flaky"] });
      expect(issues).toEqual([]);
      const { findings } = await store.list(tenantId, { limit: 10, offset: 0 });
      expect(await store.dismiss(tenantId, findings[0]!.id, "will_not_fix", "Ana", new Date())).toBe(true);

      expect(await sweep()).toMatchObject({ explored: [], results: [] });

      // Only the files of one area changed, so that one comes first.
      commit(name, { "src/teams.js": "// teams, changed\n" });
      expect((await sweep()).explored).toEqual(["teams", "cart"]);
      const after = await store.list(tenantId, { limit: 10, offset: 0 });
      expect(after.findings.map(({ state, seen }) => [state, seen])).toEqual([["dismissed", 2]]);
    });
  }, 120_000);
});
