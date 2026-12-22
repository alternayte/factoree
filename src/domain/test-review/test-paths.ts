/** docs/specs/test-review.md. The paths a removal may change: test files and what only tests read. */
const TEST_FOLDER = /(^|\/)(tests?|__tests__|__snapshots__|specs?|e2e|testdata|androidTest|integrationTest)\//i;
/** A .NET or Java test project folder, such as `Shop.Tests/` or `Shop.IntegrationTests/`. */
const TEST_PROJECT_FOLDER = /(^|\/)[\w.-]*[.\-_]?(?:Unit|Integration|Acceptance|Functional)?\.?Tests\//;
const TEST_FILE = /(^|\/)(?:test_[^/]+\.py|conftest\.py|[^/]+(?:_test|_spec)\.[a-z]+|[^/]+\.(?:test|spec|e2e|cy)\.[cm]?[jt]sx?|[^/]+(?:Tests?|TestCase|IT|Spec)\.(?:java|kt|kts|scala|groovy|cs|fs|vb|swift|php))$/;

export const isTestPath = (path: string): boolean => TEST_FOLDER.test(path) || TEST_PROJECT_FOLDER.test(path) || TEST_FILE.test(path);
