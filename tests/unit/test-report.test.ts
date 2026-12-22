import { describe, expect, it } from "vitest";
import { parseTestReport } from "~/domain/validation/test-report.js";

/** Vitest `--reporter=junit`, as it wrote it. */
const VITEST = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="0.004142167">
    <testsuite name="a.test.js" tests="3" failures="1" errors="0" skipped="1" time="0.004142167">
        <testcase classname="a.test.js" name="cart &gt; adds &gt; one" time="0.25">
        </testcase>
        <testcase classname="a.test.js" name="cart &gt; splits" time="0.5">
            <failure message="expected 1 to be 2 // Object.is equality" type="AssertionError">
AssertionError: expected 1 to be 2 // Object.is equality
            </failure>
        </testcase>
        <testcase classname="a.test.js" name="cart &gt; later" time="0">
            <skipped/>
        </testcase>
    </testsuite>
</testsuites>`;

/** `dotnet test --logger trx` of an MSTest project, with the attributes the reader does not use removed. */
const TRX = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<TestRun id="6b2a63b5" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testId="18ae" testName="Later" outcome="NotExecuted"><Output/></UnitTestResult>
    <UnitTestResult testId="1cf0" testName="Total" duration="00:01:00.5000000" outcome="Passed" />
    <UnitTestResult testId="1f01" testName="Rows (2)" duration="00:00:00.0040000" outcome="Passed" />
    <UnitTestResult testId="1570" testName="Shop.Tests.CartTests.Split" duration="00:00:00.0140000" outcome="Failed">
      <Output><ErrorInfo><Message>Assert.AreEqual failed.</Message></ErrorInfo></Output>
    </UnitTestResult>
  </Results>
  <TestDefinitions>
    <UnitTest name="Later" id="18ae"><Execution id="e"/><TestMethod className="Shop.Tests.CartTests" name="Later" /></UnitTest>
    <UnitTest name="Total" id="1cf0"><TestMethod className="Shop.Tests.CartTests, Shop.Tests, Version=1.0.0.0" name="Total" /></UnitTest>
    <UnitTest name="Rows (2)" id="1f01"><TestMethod className="Shop.Tests.CartTests" name="Rows" /></UnitTest>
    <UnitTest name="Split" id="1570"><TestMethod className="Shop.Tests.CartTests" name="Split" /></UnitTest>
  </TestDefinitions>
</TestRun>`;

const go = (events: Array<Record<string, unknown>>): string =>
  events.map((event) => JSON.stringify({ Package: "example.test/shop", ...event })).join("\n");

describe("parseTestReport", () => {
  it("reads JUnit XML", () => {
    expect(parseTestReport(VITEST)).toEqual({
      format: "junit",
      tests: [
        { id: "a.test.js.cart > adds > one", file: null, status: "passed", durationMs: 250 },
        { id: "a.test.js.cart > splits", file: null, status: "failed", durationMs: 500 },
        { id: "a.test.js.cart > later", file: null, status: "skipped", durationMs: 0 },
      ],
    });
  });

  it("reads a surefire time over a thousand seconds, and passes a test that passed on its rerun", () => {
    const report = parseTestReport(
      `<testsuite name="s"><testcase classname="a.B" name="slow" time="1,234.5"><flakyFailure message="x">trace</flakyFailure></testcase></testsuite>`,
    );
    expect(report?.tests).toEqual([{ id: "a.B.slow", file: null, status: "passed", durationMs: 1_234_500 }]);
  });

  it("reads each construct where it starts, so a comment sign in a log hides no later test", () => {
    const report = parseTestReport(
      `<testsuite name="s"><testcase classname="a" name="one"/><system-out><![CDATA[<!-- open]]></system-out><testcase classname="a" name="two"/>` +
        `<!-- <![CDATA[ --><testcase classname="a" name="three"/><system-out><![CDATA[--> <testcase classname="a" name="printed"/>]]></system-out></testsuite>`,
    );
    expect(report?.tests.map((test) => test.id)).toEqual(["a.one", "a.two", "a.three"]);
  });

  it("reads TRX, with the class name of each definition", () => {
    expect(parseTestReport(TRX)).toEqual({
      format: "trx",
      tests: [
        { id: "Shop.Tests.CartTests.Later", file: null, status: "skipped", durationMs: null },
        { id: "Shop.Tests.CartTests.Total", file: null, status: "passed", durationMs: 60_500 },
        { id: "Shop.Tests.CartTests.Rows (2)", file: null, status: "passed", durationMs: 4 },
        { id: "Shop.Tests.CartTests.Split", file: null, status: "failed", durationMs: 14 },
      ],
    });
  });

  it("reads several TRX files joined into one", () => {
    expect(parseTestReport(`${TRX}\n${TRX}`)?.tests).toHaveLength(8);
  });

  it("reads go test -json, and takes the time of the subtests off their parent", () => {
    const report = parseTestReport(
      `# build output\n${go([
        { Action: "start" },
        { Action: "run", Test: "TestSplit" },
        { Action: "run", Test: "TestSplit/even" },
        { Action: "output", Test: "TestSplit/even", Output: "--- PASS: TestSplit/even (0.50s)\n" },
        { Action: "pass", Test: "TestSplit/even", Elapsed: 0.5 },
        { Action: "run", Test: "TestSplit/odd" },
        { Action: "fail", Test: "TestSplit/odd", Elapsed: 0.25 },
        { Action: "fail", Test: "TestSplit", Elapsed: 1 },
        { Action: "run", Test: "TestLater" },
        { Action: "skip", Test: "TestLater", Elapsed: 0 },
        { Action: "run", Test: "TestPanics" },
        { Action: "fail", Elapsed: 3 },
      ])}`,
    );
    expect(report).toEqual({
      format: "go",
      tests: [
        { id: "example.test/shop.TestSplit/even", file: null, status: "passed", durationMs: 500 },
        { id: "example.test/shop.TestSplit/odd", file: null, status: "failed", durationMs: 250 },
        { id: "example.test/shop.TestSplit", file: null, status: "failed", durationMs: 250 },
        { id: "example.test/shop.TestLater", file: null, status: "skipped", durationMs: 0 },
        { id: "example.test/shop.TestPanics", file: null, status: "failed", durationMs: null },
      ],
    });
  });

  it("gives null for a report it does not read", () => {
    expect(parseTestReport("")).toBeNull();
    expect(parseTestReport("ok  example.test/shop 0.5s")).toBeNull();
    expect(parseTestReport(`<coverage line-rate="1"></coverage>`)).toBeNull();
  });
});
