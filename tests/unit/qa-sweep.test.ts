import { describe, expect, it } from "vitest";
import { chooseWork, unfinishedWorkReason, type EndedSession, type WorkInput, type WorkRepository } from "~/domain/qa-sweep/choose-work.js";
import { localStorageState } from "~/domain/qa-sweep/local-storage-state.js";
import type { QaAreaRecord } from "~/domain/qa-sweep/qa-sweep.js";
import { judgeReplays, replayOf, type ReplayRun } from "~/domain/qa-sweep/replay.js";
import { docPathsOf } from "~/domain/qa-sweep/session-results.js";
import type { FaultSignal } from "~/domain/validation/fault-signals.js";
import type { AssertionOutcome } from "~/domain/validation/validation-result.js";

const at = (day: number): Date => new Date(Date.UTC(2026, 0, day));
const repository = (name: string, change: Partial<WorkRepository> = {}): WorkRepository => ({ repositoryFullName: name, sha: "new", mappedSha: "new", lastExplorerAt: null, ...change });
const area = (repositoryFullName: string, name: string, change: Partial<QaAreaRecord> = {}): QaAreaRecord => ({
  id: `${repositoryFullName}/${name}`,
  repositoryFullName,
  name,
  purpose: "",
  rank: 1,
  routes: [],
  sourcePaths: [],
  active: true,
  changed: false,
  lastExploredSha: null,
  lastExploredAt: null,
  createdAt: at(1),
  ...change,
});
const explored = (day: number, change: Partial<QaAreaRecord> = {}): Partial<QaAreaRecord> => ({ lastExploredSha: "old", lastExploredAt: at(day), ...change });
const choose = (input: Partial<WorkInput>): string => {
  const choice = chooseWork({ repositories: [repository("a")], areas: [], sessions: [], explorersBefore: 0, ...input });
  return choice.kind === "explore" ? choice.area.id : choice.kind === "map" ? `map ${choice.repository.repositoryFullName}` : choice.kind;
};

describe("the next session of a QA sweep (docs/specs/qa-sweep.md, Areas)", () => {
  it("takes areas never explored by rank, then changed ones, then the one explored longest ago", () => {
    const areas = [area("a", "old", explored(2)), area("a", "changed", explored(9, { changed: true })), area("a", "second", { rank: 2 }), area("a", "first")];
    const order: string[] = [];
    for (let left = areas; left.length > 0; left = left.filter((entry) => entry.id !== order.at(-1))) order.push(choose({ areas: left }));
    expect(order).toEqual(["a/first", "a/second", "a/changed", "a/old"]);
  });

  it("gives every third explorer the area that waited longest", () => {
    const areas = [area("a", "new", { createdAt: at(20) }), area("a", "waits", explored(2))];
    expect([0, 1, 2].map((explorersBefore) => choose({ areas, explorersBefore }))).toEqual(["a/new", "a/new", "a/waits"]);
  });

  it("lets the repositories take turns, and maps a repository with a new commit first", () => {
    const repositories = [repository("a", { lastExplorerAt: at(5) }), repository("b", { lastExplorerAt: at(4) })];
    expect(choose({ repositories, areas: [area("a", "x"), area("b", "y")] })).toBe("b/y");
    expect(choose({ repositories: [repositories[0]!, repository("b", { mappedSha: "old" })], areas: [area("a", "x"), area("b", "y")] })).toBe("map b");
  });

  it("starts nothing when every area was explored at this commit, and waits for a mapper that still runs", () => {
    expect(choose({ areas: [area("a", "x", { lastExploredSha: "new", lastExploredAt: at(3) })] })).toBe("none");
    const mapper = { role: "mapper" as const, repositoryFullName: "a", areaId: null };
    expect(choose({ repositories: [repository("a", { mappedSha: null })], sessions: [{ ...mapper, status: "running" }] })).toBe("wait");
    // A mapper that failed does not start again in the same sweep.
    expect(choose({ repositories: [repository("a", { mappedSha: null })], sessions: [{ ...mapper, status: "failed" }] })).toBe("none");
  });
});

// A sweep on the live install lost both mappers to runs and read "finished" with nothing explored and no reason.
describe("the reason of a sweep that left work undone", () => {
  const session = (repositoryFullName: string, status: EndedSession["status"], reason: string | null = null): EndedSession => ({ role: "mapper", repositoryFullName, areaId: null, findingId: null, status, reason });
  const taken = "A run took the sandbox of the session.";

  it("names each piece of work with no result, once", () => {
    expect(unfinishedWorkReason([session("acme/shop", "taken", taken), session("acme/blog", "taken", taken), session("acme/shop", "taken", taken), session("acme/blog", "failed", "The mapper wrote no result.")])).toBe(
      "2 sessions gave no result, so the next sweep takes the work again. The mapper of acme/shop: A run took the sandbox of the session. The mapper of acme/blog: The mapper wrote no result.",
    );
  });

  it("says nothing when a later start finished the work", () => {
    expect(unfinishedWorkReason([session("acme/shop", "taken", taken), session("acme/shop", "finished")])).toBeNull();
  });
});

describe("the result of the runs of a reproduction", () => {
  const entry = { kind: "http", requests: [{ method: "POST", path: "/api/teams/7?x=1" }] };
  const run = (result: ReplayRun["result"], ...signatures: string[]): ReplayRun => ({ result, signatures, reason: "" });
  const judge = (...runs: ReplayRun[]): string | undefined => judgeReplays(entry, runs)?.result;

  it("proves a finding only when 3 runs fail with one signature that all share", () => {
    expect(judge(run("failed", "s"), run("failed", "s"))).toBeUndefined();
    expect(judge(run("failed", "s"), run("failed", "t", "s"), run("failed", "s"))).toBe("proven");
    expect(judge(run("failed", "s"), run("failed", "t"), run("failed", "s"))).toBe("flaky");
    expect(judge(run("passed"), run("failed", "s"), run("passed"))).toBe("flaky");
    expect(judge(run("passed"), run("passed"), run("passed"))).toBe("not_reproduced");
    expect(judge(run("other"), run("other"), run("other"))).toBe("step_failed");
    expect(judge(run("blocked"))).toBe("not_checked");
  });

  // DI-21.713. On a live install a planted 500 waited for a person, because README.md also described the page.
  it("makes an expectation a fault when a 500 of the app shows it in all 3 runs", () => {
    const steps = [{ action: "goto", path: "/settings" }, { action: "expectText", selector: "role=status", text: "Saved" }];
    const page = { kind: "browser", steps };
    const outcome = (...faults: FaultSignal[]): AssertionOutcome =>
      ({ result: "FAIL", reason: "The status shows nothing.", faults, artifacts: [{ kind: "assertion-log", metadata: { steps: [{ index: 1, action: "expectText", passed: false, detail: "no text" }] } }] }) as unknown as AssertionOutcome;
    const broke: FaultSignal = { kind: "server_error", route: "/api/settings", method: "PUT", status: 500 };
    const replay = (...faults: FaultSignal[]): ReplayRun => replayOf("expectation", page, outcome(...faults));

    expect(judgeReplays(page, [replay(broke), replay(broke), replay(broke)])).toEqual({ kind: "fault", result: "proven", signature: "server_error PUT /api/settings 500" });
    expect(replay(broke).reason).toContain("PUT /api/settings answered 500.");
    const once = judgeReplays(page, [replay(broke), replay(), replay()]);
    expect(once).toMatchObject({ result: "proven", signature: expect.stringMatching(/^expectation /) as string });
    expect(once).not.toHaveProperty("kind");
  });

  // DI-21.734. The page always holds two status elements, so this check fails after a correct fix too.
  it("proves no expectation with a selector that matches two elements", () => {
    const page = { kind: "browser", steps: [{ action: "goto", path: "/settings" }, { action: "expectText", selector: "role=status", text: "Saved" }] };
    const detail = "locator.textContent: Error: strict mode violation: locator('role=status') resolved to 2 elements:";
    const outcome = { result: "FAIL", reason: detail, faults: [], artifacts: [{ kind: "assertion-log", metadata: { steps: [{ index: 1, action: "expectText", passed: false, detail }] } }] } as unknown as AssertionOutcome;
    const run = replayOf("expectation", page, outcome);

    expect(judgeReplays(page, [run, run, run])).toMatchObject({ result: "step_failed" });
  });
});

// docs/specs/caught-crash.md. The app shows "Something went wrong!", and the browser reports no uncaught error.
describe("a crash that the app catches", () => {
  const steps = [{ action: "goto", path: "/library/17" }, { action: "expectVisible", selector: "role=main" }];
  const page = { kind: "browser", steps };
  const caught = (message: string): FaultSignal => ({ kind: "caught_error", route: "/library/17", message });
  const replay = (step: number, ...faults: FaultSignal[]): ReplayRun =>
    replayOf("fault", page, {
      result: "FAIL",
      reason: "The selector `role=main` never matched within 30 s.",
      faults,
      artifacts: [{ kind: "assertion-log", metadata: { steps: [{ index: step, action: steps[step]!.action, passed: false, detail: "" }] } }],
    } as unknown as AssertionOutcome);
  const judge = (...runs: ReplayRun[]) => judgeReplays(page, runs);

  it("is proven when the same error and the same failed step show in all 3 runs", () => {
    const crash = replay(1, caught("TypeError: title 17 has no map"));
    expect(judge(crash, replay(1, caught("TypeError: title 18 has no map")), crash)).toEqual({
      result: "proven",
      signature: "caught_error /library/# TypeError: title # has no map, expectVisible role=main",
    });
    expect(crash.reason).toContain("TypeError: title 17 has no map");
    expect(judge(crash, replay(0, caught("TypeError: title 17 has no map")), crash)?.result).toBe("flaky");
  });

  it("is not proven by a failed step alone, and an uncaught error comes first", () => {
    expect(judge(replay(1), replay(1), replay(1))?.result).toBe("step_failed");
    expect(replay(1, caught("TypeError: a"), { kind: "page_error", route: "/library/17", message: "TypeError: b" }).signatures).toEqual(["page_error /library/# TypeError: b"]);
  });
});

// DI-21.711. On a live install every finding that cited README.md was dropped, because the explorer sees it as docs/README.md.
describe("the path of a doc that an explorer cites", () => {
  it("finds the file of the repository from each path that the explorer sees", () => {
    const folder = "/workspace/explorer/docs";
    for (const cited of ["README.md", "docs/README.md", "/workspace/explorer/docs/README.md"]) expect(docPathsOf(cited, folder)).toContain("README.md");
    expect(docPathsOf("docs/teams.md", folder)[0]).toBe("docs/teams.md");
    expect(docPathsOf("docs/docs/teams.md", folder)).toContain("docs/teams.md");
  });
});

describe("the sign-in of an account for a browser inside the sandbox", () => {
  it("moves the cookies and the storage of the public preview to localhost, and no other", () => {
    const state = JSON.parse(
      localStorageState(
        JSON.stringify({
          cookies: [
            { name: "sid", domain: "4173-box.preview.test", secure: true, sameSite: "None" },
            { name: "other", domain: "login.example.test", secure: true, sameSite: "None" },
          ],
          origins: [{ origin: "https://4173-box.preview.test", localStorage: [{ name: "token", value: "t" }] }],
        }),
        "https://4173-box.preview.test",
        "http://localhost:4173",
      ),
    ) as unknown;
    expect(state).toEqual({
      cookies: [
        { name: "sid", domain: "localhost", secure: false, sameSite: "Lax" },
        { name: "other", domain: "login.example.test", secure: true, sameSite: "None" },
      ],
      origins: [{ origin: "http://localhost:4173", localStorage: [{ name: "token", value: "t" }] }],
    });
  });
});
