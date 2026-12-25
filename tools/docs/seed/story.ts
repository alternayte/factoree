// The story run of the docs: FAC-107, a wrong count on the library page of Anthology. The pages of the
// docs follow this run from the ticket to the pull request. A real run gave its criteria, times, tokens,
// costs and results. The ids, the hashes and the transcripts are invented.
import { ago, HOUR, MINUTE, SECOND } from "../clock.js";
import { sha, sha256 } from "../ids.js";
import type { DetailedRun } from "./detailed-run.js";

const PAGE = "src/Anthology/ClientApp/src/routes/library/index.tsx";
const MODEL = "deepseek/deepseek-flash";
const baseSha = sha("anthology-main");

const PATCH = `diff --git a/${PAGE} b/${PAGE}
index 9d83367..3d161c4 100644
--- a/${PAGE}
+++ b/${PAGE}
@@ -130,7 +130,7 @@ function LibraryPage() {
           </h1>
           {items.length > 0 && (
             <p className="text-[0.8125rem] text-text-muted mt-0.5">
-              {items.length} titles
+              {filtered.length} {filtered.length === 1 ? 'title' : 'titles'}
             </p>
           )}
         </div>
`;

const file = (path: string, authority: DetailedRun["context"][number]["authority"], reason: string, classification: "required" | "reference" = "required"): DetailedRun["context"][number] => ({
  reference: { sourceId: "repository", ref: `repository:alternayte/anthology:${path}`, repository: "alternayte/anthology", sha: baseSha, path },
  ...{ sourceVersion: baseSha, authority, reason, classification, topics: ["library"], contentSha256: sha256(path) },
});

const TESTS = ["CreatorTitleTests.cs", "CuratedListTests.cs", "ListIntegrationTests.cs", "OpenLibraryCoverConfigTests.cs", "SearchLocalTests.cs", "AdminEndpointTests.cs", "Anthology.Tests.csproj"];

/** Each criterion with its result at the base commit. A null text passes there. */
const CRITERIA: Array<{ statement: string; missingOnBase: string | null; preconditions: string }> = [
  { statement: "With exactly one title in the library and no search text, the count under the Library heading reads \"1 title\".", missingOnBase: "1 title", preconditions: "The library holds one title." },
  { statement: "With search text in the library search box, the count under the Library heading equals the number of titles the library list shows.", missingOnBase: "2 titles", preconditions: "The library holds three titles, and the search text matches two." },
  { statement: "With two or more titles in the library and no search text, the count under the Library heading reads \"<n> titles\" where n is the number of titles shown, for example \"2 titles\".", missingOnBase: null, preconditions: "The library holds two titles." },
  { statement: "When the library search filters the list to exactly one title, the count under the Library heading reads \"1 title\".", missingOnBase: "1 title", preconditions: "The library holds three titles, and the search text matches one." },
  { statement: "When the library search matches no titles and the library itself is not empty, the count under the Library heading reflects zero titles, reading \"0 titles\".", missingOnBase: "0 titles", preconditions: "The library holds three titles, and the search text matches none." },
];
const criteria = CRITERIA.map((criterion, index) => ({ ...criterion, id: `VAL-UI-00${index + 1}`, statement: `${criterion.statement} Check: /library/` }));

export const STORY: DetailedRun = {
  key: "FAC-107",
  title: "Library count is wrong for one title and for a search",
  repository: "alternayte/anthology",
  provider: "e2b",
  start: ago(HOUR + 47 * MINUTE + 12 * SECOND),
  autonomy: "L3",
  baseSha,
  commitSha: sha("FAC-107-commit"),
  patch: PATCH,
  goal: "The count under the Library heading is the number of titles that the list shows, with the correct word for one title.",
  assertions: criteria.map(({ id, statement, missingOnBase, preconditions }, index) => ({
    ...{ id, requirement: `AC-R${index + 1}`, statement, method: "browser", evidence: ["screenshot", "network", "assertion-log"], preconditions: [preconditions] },
    onBase: missingOnBase === null ? "passes" : "fails",
  })),
  results: criteria.map(({ id }) => ({ attempt: 1, key: id, result: "PASS", reason: `Every step of the browser scenario for "${id}" passed.` })),
  base: criteria.map(({ id, missingOnBase }) =>
    missingOnBase === null
      ? { key: id, outcome: "passes_on_base", reason: `Every step of the browser scenario for "${id}" passed.` }
      : { key: id, outcome: "fails_on_base", reason: `The browser scenario for "${id}" failed: The selector \`text="${missingOnBase}"\` never matched within 30 s.` },
  ),
  findings: [],
  context: [
    {
      reference: { sourceId: "linear", ref: "linear:issue:FAC-107", repository: null, sha: null, path: null },
      ...{ sourceVersion: "FAC-107", authority: "work_item_decision", reason: "the Work Item is the product intent of this Run", classification: "required", topics: ["library"], contentSha256: sha256("FAC-107") },
    },
    file(".factoree/config.yaml", "repository_configuration", "the repository configuration of SDD section 15"),
    file("README.md", "repository_readme", "the repository README"),
    ...TESTS.map((name) => file(`tests/Anthology.Tests/${name}`, "executable_tests", "an executable test that shows the current behavior")),
    file("src/Anthology/openapi.json", "machine_readable_contract", "a versioned machine-readable contract", "reference"),
    file("tests/Anthology.Tests/CatalogProviderTests.cs", "executable_tests", "an executable test that shows the current behavior", "reference"),
  ],
  search: [],
  steps: [
    { status: "PREPARING", stage: "prepare_sandbox", attempt: 1, from: 6.6, seconds: 74.7 },
    {
      ...{ status: "REFINING", stage: "refiner", attempt: 1, from: 90.9, seconds: 108.7 },
      session: {
        ...{ role: "refiner", model: MODEL, effort: "high", input: 42_710, output: 1_973, reasoning: 4_622, cacheRead: 320_384, costUsd: 0.0113, turns: 9, modelSeconds: 98.4, toolSeconds: 2.4 },
        transcript: [
          { after: 4, say: "I read the page that shows the count first." },
          { after: 3, tool: "read", input: { filePath: PAGE, offset: 90, limit: 60 }, output: " 93  const items = data?.pages.flatMap((p) => p.items ?? []) ?? []\n 94  const filtered = searchTerm\n 95    ? items.filter((item) => item.title?.toLowerCase().includes(searchTerm.toLowerCase()))\n 96    : items\n…\n131          {items.length > 0 && (\n132            <p className=\"text-[0.8125rem] text-text-muted mt-0.5\">\n133              {items.length} titles", seconds: 0.2 },
          { after: 31, think: "The ticket names 3 cases. A search can also leave one title or none. The sentence \"The count must be the number of titles that the list shows\" implies both." },
          { after: 38, say: "I propose 5 criteria: 3 from the ticket and 2 that one sentence of the ticket implies. Criterion 3 passes on the base commit. The others fail there." },
          { after: 24, say: "Open question: when the search matches no title, does the page show \"0 titles\" or hide the count? The ticket says that the count is the number of titles in the list, so the answer is \"0 titles\"." },
        ],
      },
    },
    { status: "RESOLVING_CONTEXT", attempt: 1, seconds: 2 },
    { status: "BUILDING_VALIDATION_CONTRACT", attempt: 1, seconds: 1.4 },
    {
      ...{ status: "IMPLEMENTING", stage: "implementer", attempt: 1, from: 203.2, seconds: 13.5 },
      session: {
        ...{ role: "implementer", model: MODEL, effort: "max", input: 32_221, output: 402, reasoning: 121, cacheRead: 121_216, costUsd: 0.0055, turns: 5, modelSeconds: 6.8, toolSeconds: 3.7 },
        transcript: [
          { after: 1, say: "I read the criteria and the library page." },
          { after: 1, tool: "read", input: { filePath: PAGE, offset: 90, limit: 50 }, output: " 94  const filtered = searchTerm\n 95    ? items.filter((item) => item.title?.toLowerCase().includes(searchTerm.toLowerCase()))\n 96    : items\n…\n128          <h1 className=\"text-[1.5rem] font-semibold tracking-tight text-text-primary\">\n129            Library\n130          </h1>\n131          {items.length > 0 && (\n132            <p className=\"text-[0.8125rem] text-text-muted mt-0.5\">\n133              {items.length} titles\n134            </p>\n135          )}", seconds: 0.2 },
          { after: 2, think: "The list draws `filtered`, and the count reads `items`. The count must read `filtered`, with \"title\" for one. The outer condition stays on `items`, so a search with no match shows \"0 titles\"." },
          { after: 1, tool: "edit", input: { filePath: PAGE, oldString: "{items.length} titles", newString: "{filtered.length} {filtered.length === 1 ? 'title' : 'titles'}" }, output: "Edit applied successfully.", seconds: 0.3 },
          { after: 1, tool: "bash", input: { command: "cd src/Anthology/ClientApp && npx tsc --noEmit", description: "Type check the client" }, output: "", seconds: 3.2 },
          { after: 1, say: "The count now reads the filtered list, and it says \"title\" for one title. I changed one line." },
        ],
      },
    },
    { status: "IMPLEMENTING", stage: "prepare_check_sprite", attempt: 1, from: 216.9, seconds: 38.8 },
    { status: "VERIFYING", stage: "verify", attempt: 1, from: 255.86, seconds: 40.6 },
    // The reviewer gets a check sprite of its own, and it works while the validator does.
    { status: "VERIFYING", stage: "prepare_check_sprite", attempt: 1, from: 255.87, seconds: 39.3 },
    { status: "USER_VALIDATING", stage: "preview_build", attempt: 1, from: 297.5, seconds: 10.2 },
    {
      ...{ status: "USER_VALIDATING", stage: "validator", attempt: 1, from: 299.6, seconds: 158.8 },
      session: {
        ...{ role: "validator", model: MODEL, effort: "low", input: 46_065, output: 4_118, reasoning: 9_900, cacheRead: 651_008, costUsd: 0.0173, turns: 19, modelSeconds: 151.2, toolSeconds: 2.8 },
        transcript: [
          { after: 4, say: "I write one browser check for each frozen criterion. I do not see the code change." },
          { after: 12, tool: "bash", input: { command: "agent-browser open http://localhost:33000/library/ && agent-browser snapshot -i", description: "Find the search box and the count" }, output: "- heading \"Library\" [level=1]\n- text: 3 titles\n- textbox \"Search library\" [ref=e14]\n- link \"Dune\" [ref=e21]\n- link \"Dune Messiah\" [ref=e22]\n- link \"Arrival\" [ref=e23]", seconds: 1.4 },
          { after: 61, think: "Criterion 2 needs a search that leaves more than one title and less than all of them. \"dune\" leaves 2 of 3. Criterion 4 needs \"arrival\", and criterion 5 needs a text that no title holds." },
          { after: 52, tool: "write", input: { filePath: ".factoree/plan.json", content: "{ \"entries\": [ { \"assertion\": \"VAL-UI-002\", \"steps\": [\n  { \"action\": \"goto\", \"url\": \"/library/\" },\n  { \"action\": \"fill\", \"selector\": \"role=textbox[name=\\\"Search library\\\"]\", \"value\": \"dune\" },\n  { \"action\": \"waitFor\", \"selector\": \"text=\\\"2 titles\\\"\" },\n  { \"action\": \"screenshot\", \"name\": \"filtered-count-matches-list\" } ] } ] }" }, output: "Wrote file successfully.", seconds: 0.2 },
          { after: 9, say: "The plan holds 5 entries. Factoree runs them." },
        ],
      },
    },
    {
      ...{ status: "USER_VALIDATING", stage: "reviewer", attempt: 1, from: 300.4, seconds: 12.3 },
      session: {
        ...{ role: "reviewer", model: MODEL, effort: "high", input: 28_202, output: 362, reasoning: 283, cacheRead: 56_448, costUsd: 0.0048, turns: 3, modelSeconds: 6.1, toolSeconds: 0.1 },
        transcript: [
          { after: 1, say: "I read the diff, the frozen criteria and the page. I did not write this change." },
          { after: 1, tool: "bash", input: { command: "git diff --stat HEAD", description: "Show the changed files" }, output: ` ${PAGE} | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)`, seconds: 0.1 },
          { after: 7, say: "The count reads the list that the page draws, and the outer condition still reads the whole library. The change is correct for all 5 criteria. I have no finding." },
        ],
      },
    },
    { status: "USER_VALIDATING", stage: "browser_assertions", attempt: 1, from: 458.4, seconds: 52.4 },
    {
      ...{ status: "REVIEWING", stage: "base_run", attempt: 1, from: 522.5, seconds: 363.3 },
      events: [{ kind: "base_run", stage: "USER_VALIDATING", message: "Factoree ran the checks of attempt 1 at the base commit.", detail: { ran: true, reason: null, round: 1 } }],
    },
    { status: "PUBLISHING", stage: "publish", attempt: 1, from: 886.1, seconds: 6.9 },
    { status: "PUBLISHING", attempt: 1, seconds: 3.7 },
  ],
  end: { status: "READY_FOR_HUMAN", lastStatus: "PUBLISHING" },
  repairs: 0,
  repairLimit: 2,
  artifacts: [
    ...criteria.flatMap(({ id }, index): DetailedRun["artifacts"] => [
      { kind: "screenshot", name: `${id}-count.png`, contentType: "image/png", bytes: 118_400 + index * 3_270, attempt: 1, key: id },
      { kind: "screenshot", name: `${id}-final.png`, contentType: "image/png", bytes: 119_100 + index * 3_190, attempt: 1, key: id },
      { kind: "video", name: `${id}.webm`, contentType: "video/webm", bytes: 412_600 + index * 21_840, attempt: 1, key: id },
      { kind: "console", name: `${id}-console.log`, contentType: "text/plain", bytes: 1_204 + index * 88, attempt: 1, key: id },
      { kind: "network", name: `${id}-network.json`, contentType: "application/json", bytes: 38_410 + index * 1_120, attempt: 1, key: id },
      { kind: "assertion-log", name: `${id}-assertions.log`, contentType: "text/plain", bytes: 2_310 + index * 140, attempt: 1, key: id },
    ]),
    { kind: "proof_pack_document", name: "proof-pack.json", contentType: "application/json", bytes: 34_180, attempt: 1 },
  ],
  pullRequest: { number: 36, title: "Library count is wrong for one title and for a search (FAC-107)" },
};
