import { xmlRoot, xmlTags } from "./xml-tags.js";

/**
 * docs/specs/test-review.md. Reads a test report in one of three formats, detected from the content:
 * JUnit XML, TRX and `go test -json`. Pure: no I/O. A report Factoree cannot read gives null and
 * never a guess. A file that holds several reports of one format one after the other reads as one
 * report, so a solution that writes one TRX file per project can join them with `cat`.
 */

export type TestReportFormat = "junit" | "trx" | "go";

/** `skipped` is a test the runner listed and did not run. */
export type TestStatus = "passed" | "failed" | "skipped";

export interface TestCase {
  /**
   * The full name: the class, the suite or the Go package, and the test. Two cases can share one id,
   * for example two rows of one data-driven test, so a comparison counts ids and never keys on them.
   */
  id: string;
  /** The test file as the report writes it, or null. Only some JUnit writers name it. */
  file: string | null;
  status: TestStatus;
  /** Null when the report names no time. A Go test with subtests holds the time outside them. */
  durationMs: number | null;
}

export interface TestReport {
  format: TestReportFormat;
  tests: TestCase[];
}

const joinId = (owner: string, name: string): string =>
  owner === "" || name === owner || name.startsWith(`${owner}.`) ? name : name === "" ? owner : `${owner}.${name}`;

/** Seconds as JUnit writes them. Surefire groups thousands with a comma. */
const secondsToMs = (text: string | undefined): number | null => {
  if (text === undefined || text.trim() === "") return null;
  const seconds = Number(text.replace(/,/g, ""));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
};

// JUnit: `<testcase classname name time file>` holds `<failure>`, `<error>` or `<skipped>`. A
// surefire rerun (`<flakyFailure>`) ends passed, so only the three names count.
const parseJunit = (content: string): TestReport => {
  const tests: TestCase[] = [];
  let current: TestCase | null = null;
  for (const tag of xmlTags(content)) {
    if (tag.name === "testcase") {
      if (tag.closing) {
        current = null;
        continue;
      }
      const test: TestCase = {
        id: joinId(tag.attributes.get("classname") ?? "", tag.attributes.get("name") ?? ""),
        file: tag.attributes.get("file") ?? null,
        // Some writers put the result in an attribute and write no child.
        status: tag.attributes.get("status") === "skipped" || tag.attributes.get("status") === "disabled" ? "skipped" : "passed",
        durationMs: secondsToMs(tag.attributes.get("time")),
      };
      tests.push(test);
      current = tag.selfClosing ? null : test;
    } else if (current !== null && !tag.closing) {
      if (tag.name === "failure" || tag.name === "error") current.status = "failed";
      else if (tag.name === "skipped" && current.status !== "failed") current.status = "skipped";
    }
  }
  return { format: "junit", tests };
};

/** A .NET TimeSpan: `[d.]hh:mm:ss[.fffffff]`. */
const TIME_SPAN = /^(?:(\d+)\.)?(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/;
const timeSpanToMs = (text: string | undefined): number | null => {
  const match = TIME_SPAN.exec(text?.trim() ?? "");
  if (match === null) return null;
  return (((Number(match[1] ?? "0") * 24 + Number(match[2])) * 60 + Number(match[3])) * 60 + Number(match[4])) * 1000;
};

const TRX_SKIPPED = new Set(["NotExecuted", "NotRunnable", "Inconclusive", "Pending", "Disconnected"]);
const TRX_PASSED = new Set(["Passed", "PassedButRunAborted", "Warning", "Completed"]);

// TRX: `<UnitTestResult testId testName outcome duration>` holds the result. The class name is in
// `<UnitTest id><TestMethod className>`, which follows the results, so it joins at the end. MSTest
// gives the method name only as testName, xUnit and NUnit can give the full name.
const parseTrx = (content: string): TestReport => {
  const results: Array<{ testId: string; name: string; status: TestStatus; durationMs: number | null }> = [];
  const classes = new Map<string, string>();
  let definition: string | null = null;
  for (const tag of xmlTags(content)) {
    if (tag.name === "UnitTestResult" && !tag.closing) {
      const outcome = tag.attributes.get("outcome") ?? "";
      results.push({
        testId: tag.attributes.get("testId") ?? "",
        name: tag.attributes.get("testName") ?? "",
        // An outcome this list does not know, such as Timeout or Aborted, is no pass.
        status: TRX_PASSED.has(outcome) ? "passed" : TRX_SKIPPED.has(outcome) ? "skipped" : "failed",
        durationMs: timeSpanToMs(tag.attributes.get("duration")),
      });
    } else if (tag.name === "UnitTest") {
      definition = tag.closing || tag.selfClosing ? null : (tag.attributes.get("id") ?? null);
    } else if (tag.name === "TestMethod" && !tag.closing && definition !== null) {
      // MSTest can write an assembly-qualified class name.
      classes.set(definition, (tag.attributes.get("className") ?? "").split(",")[0]!.trim());
    }
  }
  return {
    format: "trx",
    tests: results.map((result) => ({
      id: joinId(classes.get(result.testId) ?? "", result.name),
      file: null,
      status: result.status,
      durationMs: result.durationMs,
    })),
  };
};

interface GoEvent {
  Action: string;
  Package: string;
  Test?: string;
  Elapsed?: number;
}

const goEventOf = (line: string): GoEvent | null => {
  if (!line.startsWith("{")) return null;
  try {
    const value = JSON.parse(line) as Partial<GoEvent> | null;
    return typeof value?.Action === "string" && typeof value.Package === "string" ? (value as GoEvent) : null;
  } catch {
    return null;
  }
};

const GO_STATUS: Record<string, TestStatus> = { pass: "passed", fail: "failed", skip: "skipped" };

// `go test -json`: one event per line. A test ends with pass, fail or skip. The time of a test
// includes its subtests, so the time of each direct subtest comes off its parent.
const parseGo = (content: string): TestReport => {
  const tests: TestCase[] = [];
  const ended = new Map<string, TestCase>();
  const started = new Set<string>();
  for (const raw of content.split(/\r?\n/)) {
    const event = goEventOf(raw.trim());
    if (event === null || event.Test === undefined) continue;
    const id = `${event.Package}.${event.Test}`;
    if (event.Action === "run") started.add(id);
    const status = GO_STATUS[event.Action];
    if (status === undefined) continue;
    const test: TestCase = { id, file: null, status, durationMs: event.Elapsed === undefined ? null : event.Elapsed * 1000 };
    tests.push(test);
    // `-count` runs one test several times. The newest result takes the subtests that end after it.
    ended.set(id, test);
    started.delete(id);
  }
  // A test that started and never ended: a panic or a timeout stopped the binary.
  for (const id of started) tests.push({ id, file: null, status: "failed", durationMs: null });
  // Total time first, so a parent of a parent subtracts the total time of its direct subtest.
  const totals = new Map(tests.map((test) => [test, test.durationMs]));
  for (const test of tests) {
    // A slash in the package path is no subtest, so the search starts at the test name.
    const slash = test.id.lastIndexOf("/");
    const parent = slash === -1 ? undefined : ended.get(test.id.slice(0, slash));
    const own = totals.get(test) ?? null;
    if (parent === undefined || parent === test || parent.durationMs === null || own === null) continue;
    // Parallel subtests can take more than their parent together.
    parent.durationMs = Math.max(0, parent.durationMs - own);
  }
  return { format: "go", tests };
};

/** Detects the format from the content and parses it. Null when the format is not one of the three. */
export const parseTestReport = (content: string): TestReport | null => {
  const text = content.replace(/^\uFEFF/, "");
  const root = xmlRoot(text);
  if (root !== null) {
    if (root.name === "TestRun") return parseTrx(text);
    if (root.name === "testsuites" || root.name === "testsuite") return parseJunit(text);
    return null;
  }
  // Build output can come before the first event.
  if (text.split(/\r?\n/).some((line) => goEventOf(line.trim()) !== null)) return parseGo(text);
  return null;
};
