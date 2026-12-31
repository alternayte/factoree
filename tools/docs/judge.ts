/**
 * docs/specs/docs-site.md. `just docs-judge [answers|truth|pages] [page...]` lets fresh agents mark
 * the built docs site. It runs the local `claude` CLI, so it spends model money and stays out of CI.
 *
 *   answers  An agent that can read only the Markdown copies answers site/judge/questions.yaml, and a
 *            second agent marks each answer against its key.
 *   truth    An agent with the source tries to disprove each statement of each handwritten page. Only a
 *            statement that misleads a reader fails the check. A rare exception is listed.
 *   pages    A judge sees each page as rendered beside a page of the same kind from Linear or Sentry.
 *
 * It writes site/judge/report.md and exits 1 below the bar. DOCS_JUDGE_MODEL names the model.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { parse } from "yaml";
import { z } from "zod";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const DIST = join(ROOT, "site/dist");
const DOCS = join(ROOT, "site/src/content/docs");
const MODEL = process.env.DOCS_JUDGE_MODEL ?? "sonnet";
/** Sessions at one time, over all checks. */
const PARALLEL = 8;
const SESSION_MS = 15 * 60_000;
/** The share of the answerable questions that must be right. */
const RIGHT_SHARE = 0.9;

const questionSchema = z
  .object({
    id: z.string(),
    area: z.string(),
    who: z.string(),
    critical: z.boolean().default(false),
    answerable: z.boolean().default(true),
    question: z.string(),
    key: z.union([z.string(), z.array(z.string())]),
    wrong: z.union([z.string(), z.array(z.string())]).optional(),
    source: z.unknown().optional(),
  })
  .strict();
type Question = z.infer<typeof questionSchema>;

let spent = 0;

let running = 0;
const waiting: (() => void)[] = [];
/** Runs the work when a session slot is free, so that the checks can run side by side. */
const withSlot = async <T>(work: () => Promise<T>): Promise<T> => {
  if (running >= PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  }
};

/** The CLI refuses a schema that names its own dialect. */
const cliSchema = (schema: z.ZodType): object =>
  Object.fromEntries(Object.entries(z.toJSONSchema(schema)).filter(([key]) => key !== "$schema"));

/** The sessions that gave no verdict after a second try. What they had to check is not checked, so the judge fails. */
const lost: string[] = [];

/** One fresh read-only session of the claude CLI. It loads no user setting, memory, plugin or MCP server. */
const ask = async <T>(input: { system: string; prompt: string; tools: string; cwd: string; schema: z.ZodType<T>; what: string }): Promise<T | null> => {
  const args = [
    "-p",
    "--model", MODEL,
    "--tools", input.tools,
    "--setting-sources", "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--system-prompt", input.system,
    "--output-format", "json",
    "--json-schema", JSON.stringify(cliSchema(input.schema)),
  ];
  const run = (): Promise<T> =>
    new Promise((resolve, reject) => {
      const child = spawn("claude", args, { cwd: input.cwd, timeout: SESSION_MS });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          const result = JSON.parse(out) as { total_cost_usd?: number; structured_output?: unknown; result?: string };
          spent += result.total_cost_usd ?? 0;
          resolve(input.schema.parse(result.structured_output));
        } catch (error) {
          reject(new Error(`claude ended with ${String(code)}: ${(err || out).slice(0, 400)} ${String(error).slice(0, 200)}`));
        }
      });
      child.stdin.end(input.prompt);
    });
  // One more try: a rate limit or a malformed answer is no verdict on the docs.
  return withSlot(() => run().catch(run)).catch((error: unknown) => {
    lost.push(`${input.what}: ${String(error)}`);
    return null;
  });
};

const inParallel = async <A, B>(items: A[], work: (item: A) => Promise<B>): Promise<B[]> => {
  const results: B[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      for (let index = next++; index < items.length; index = next++) results[index] = await work(items[index] as A);
    }),
  );
  return results;
};

const chunks = <A>(items: A[], size: number): A[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const walk = (directory: string): string[] =>
  readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

/** The ids of the pages, such as `operate/upgrade`. */
const pageIds = (options: { generated: boolean }): string[] =>
  walk(DOCS)
    .filter((path) => /\.mdx?$/.test(path) && (options.generated || !/^generated: true$/m.test(readFileSync(path, "utf8"))))
    .map((path) => relative(DOCS, path).replace(/\.mdx?$/, "").replace(/\/index$/, ""))
    .sort();

interface Section {
  title: string;
  passed: boolean;
  lines: string[];
}

const answersCheck = async (only: string[]): Promise<Section> => {
  const all = z.array(questionSchema).parse(parse(readFileSync(join(ROOT, "site/judge/questions.yaml"), "utf8")));
  const questions = only.length === 0 ? all : all.filter((question) => only.includes(question.id));
  // The reader gets the Markdown copies and nothing else: no source, no questions file, no web.
  const reader = mkdtempSync(join(tmpdir(), "factoree-docs-reader-"));
  try {
    for (const path of walk(DIST).filter((file) => file.endsWith(".md") || file.endsWith("/llms.txt") || file.endsWith("/openapi.json"))) {
      const target = join(reader, relative(DIST, path));
      mkdirSync(dirname(target), { recursive: true });
      cpSync(path, target);
    }
    const answers = await inParallel(chunks(questions, 4), async (batch) =>
      ask({
        what: `answers to ${batch.map((question) => question.id).join(", ")}`,
        cwd: reader,
        tools: "Read,Grep,Glob",
        system:
          "You answer questions about the product Factoree for people who run it. The current directory holds its whole public documentation as Markdown. llms.txt is the index. " +
          "Use only these files. Do not use what you know about similar products. When the docs do not hold the answer, set inDocs to false and say what is missing. " +
          "Give each answer in full: the steps, names, values and limits that the person needs.",
        prompt: `Answer each question.\n\n${batch.map((question) => `## ${question.id}\n${question.question}`).join("\n\n")}`,
        schema: z.object({
          answers: z.array(z.object({ id: z.string(), inDocs: z.boolean(), answer: z.string(), files: z.array(z.string()) })),
        }),
      }),
    );
    const byId = new Map(answers.flatMap((batch) => batch?.answers ?? []).map((answer) => [answer.id, answer]));
    const marks = await inParallel(chunks(questions, 8), async (batch) =>
      ask({
        what: `marks of ${batch.map((question) => question.id).join(", ")}`,
        cwd: reader,
        tools: "",
        system:
          "You mark answers against a key. `right`: every fact of the key is there and nothing contradicts the key. `partial`: a fact of the key is missing, and nothing is wrong. " +
          "`wrong`: a statement contradicts the key, or matches a listed wrong statement. `not-found`: the answer says that the docs do not hold it. " +
          "For a question with answerable false, `right` means that the answer says that the docs do not hold it or that the feature does not exist. Name the missing or wrong fact in `why`.",
        prompt: JSON.stringify(
          batch.map((question) => ({ id: question.id, question: question.question, answerable: question.answerable, key: question.key, wrong: question.wrong, answer: byId.get(question.id) ?? "no answer" })),
          null,
          2,
        ),
        schema: z.object({ marks: z.array(z.object({ id: z.string(), mark: z.enum(["right", "partial", "wrong", "not-found"]), why: z.string() })) }),
      }),
    );
    const markOf = new Map(marks.flatMap((batch) => batch?.marks ?? []).map((mark) => [mark.id, mark]));
    const mark = (question: Question): string => markOf.get(question.id)?.mark ?? "not-found";
    const answerable = questions.filter((question) => question.answerable);
    const right = answerable.filter((question) => mark(question) === "right").length;
    const harmful = questions.filter((question) => question.critical && mark(question) === "wrong");
    const invented = questions.filter((question) => !question.answerable && mark(question) !== "right");
    return {
      title: "Answers from the site alone",
      passed: right >= RIGHT_SHARE * answerable.length && harmful.length === 0 && invented.length === 0,
      lines: [
        `${String(right)} of ${String(answerable.length)} right. ${String(harmful.length)} wrong on a critical question. ${String(invented.length)} invented.`,
        ...questions
          .filter((question) => mark(question) !== "right")
          .map((question) => `- ${mark(question)}${question.critical ? " (critical)" : ""}: \`${question.id}\` ${markOf.get(question.id)?.why ?? "no mark"} [${(byId.get(question.id)?.files ?? []).join(", ")}]`),
      ],
    };
  } finally {
    rmSync(reader, { recursive: true, force: true });
  }
};

const truthCheck = async (only: string[]): Promise<Section> => {
  const ids = only.length === 0 ? pageIds({ generated: false }) : only;
  const results = await inParallel(chunks(ids, 2), async (batch) =>
    ask({
      what: `truth of ${batch.join(", ")}`,
      cwd: ROOT,
      tools: "Read,Grep,Glob",
      system:
        "You try to disprove the documentation of this repository. Take each statement of the given pages that the code can prove or disprove: a name, a label of the UI, a default, a limit, a command, an order of steps, a condition, a cause, a result. " +
        "Read the code for each one: src/, ui/src/, deploy/, prisma/, sandbox/. The specs in docs/ are hints and can be out of date, and CHANGELOG.md gives the release of a feature. Never use site/ as evidence. " +
        "Report a statement only when the code contradicts it, or when it promises something that the code does not do. Quote the code that proves it. " +
        "Give each one a weight. `misleads`: in an ordinary case the statement is false, or a reader who follows it does the wrong thing, sets a wrong value, looks in the wrong place or gets another result than the page says. " +
        "Each false statement on install, upgrade, backup, keys or security also has the weight `misleads`. `exception`: the statement is true in the ordinary case, and only a rare case or a setting that few people use differs. " +
        "When you are not sure, choose `misleads`. Do not report style, missing detail or a statement that you could not check.",
      prompt: `Check these pages.\n\n${batch.map((id) => `=== ${id}\n${readFileSync(join(DIST, `${id === "index" ? "index" : id}.md`), "utf8")}`).join("\n\n")}`,
      schema: z.object({
        disproved: z.array(z.object({ page: z.string(), statement: z.string(), truth: z.string(), weight: z.enum(["misleads", "exception"]), evidence: z.string().describe("file:line and the quoted code") })),
      }),
    }),
  );
  const disproved = results.flatMap((result) => result?.disproved ?? []);
  const misleading = disproved.filter((item) => item.weight === "misleads");
  const exceptions = disproved.filter((item) => item.weight === "exception");
  return {
    title: "Truth against the code",
    passed: misleading.length === 0,
    lines: [
      `${String(ids.length)} pages. ${String(misleading.length)} statements mislead a reader. ${String(exceptions.length)} leave out a rare exception.`,
      ...[...misleading, ...exceptions].map((item) => `- ${item.weight}: \`${item.page}\`: "${item.statement}" Truth: ${item.truth} (${item.evidence})`),
    ],
  };
};

const TYPES: Record<string, string> = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png", ".woff2": "font/woff2" };

/** The pages that a page of ours stands beside. */
const PEERS: [prefix: string, url: string][] = [
  ["concepts/", "https://docs.sentry.io/product/issues/"],
  ["troubleshoot/", "https://docs.sentry.io/product/issues/issue-details/"],
  ["operate/", "https://docs.sentry.io/integrations/source-code-mgmt/github/"],
  ["", "https://linear.app/docs/github"],
];
const TILE = 1_500;
const TILES = 6;

/** Pictures of a whole page, from the top, each one tall enough to read. */
const picture = async (browser: Browser, url: string, prefix: string): Promise<string[]> => {
  const page = await browser.newPage({ viewport: { width: 1_360, height: TILE }, colorScheme: "dark" });
  try {
    await page.goto(url, { waitUntil: "load", timeout: 60_000 });
    // Bring each lazy picture into view once, then go back to the top.
    // The scripts are strings, because this project has no DOM types.
    const height = await page.evaluate<number>(`(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 800) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      window.scrollTo(0, 0);
      return document.documentElement.scrollHeight;
    })()`);
    await page.waitForTimeout(600);
    const files: string[] = [];
    for (let index = 0; index < Math.min(TILES, Math.ceil(height / TILE)); index += 1) {
      const file = `${prefix}-${String(index + 1)}.png`;
      await page.evaluate(`window.scrollTo(0, ${String(index * TILE)})`);
      await page.waitForTimeout(120);
      await page.screenshot({ path: file });
      files.push(file);
    }
    return files;
  } finally {
    await page.close();
  }
};

const pagesCheck = async (only: string[]): Promise<Section> => {
  const ids = only.length === 0 ? pageIds({ generated: false }) : only;
  const shots = mkdtempSync(join(tmpdir(), "factoree-docs-pages-"));
  const server = createServer((request, response) => {
    const path = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
    const file = join(DIST, path.endsWith("/") ? `${path}index.html` : path);
    if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const browser = await chromium.launch();
  try {
    const peers = new Map<string, string[]>();
    for (const [index, [, url]] of PEERS.entries()) peers.set(url, await picture(browser, url, join(shots, `peer-${String(index)}`)));
    const marks = z.enum(["good", "fair", "poor"]);
    const judged = await inParallel(ids, async (id) => {
      const ours = await picture(browser, `http://127.0.0.1:${String(port)}/${id === "index" ? "" : `${id}/`}`, join(shots, id.replaceAll("/", "_")));
      const peer = peers.get((PEERS.find(([prefix]) => id.startsWith(prefix)) as [string, string])[1]) ?? [];
      const result = await ask({
        what: `look of ${id}`,
        cwd: shots,
        tools: "Read",
        system:
          "You judge one page of product documentation as a demanding reader who has a job to do. You see pictures of the page, and pictures of a well-regarded page of another product as the bar. Read every picture before you judge. " +
          "Mark four things as good, fair or poor. structure: the page starts with what the reader came for, and the headings and steps lead through one job. clarity: a person new to the product understands it, and nothing is vague or repeated. " +
          "choice: the pictures and diagrams are the ones that the job needs, at the step that needs them, not too few and not decoration. A page about something with no screen needs no picture. " +
          "quality: each picture is sharp, cropped to what matters, readable at its size, free of errors, spinners and implausible content, and each diagram is legible and right in shape. " +
          "poor means that a reader fails or loses trust. Name the exact place and the exact fix for each fair and poor.",
        prompt: `The page is "${id}".\nIts pictures, top to bottom: ${ours.join(", ")}\nThe page of the other product: ${peer.join(", ")}`,
        schema: z.object({ structure: marks, clarity: marks, choice: marks, quality: marks, fixes: z.array(z.object({ mark: marks, place: z.string(), fix: z.string() })) }),
      });
      return result === null ? null : { id, ...result };
    });
    const results = judged.filter((result) => result !== null);
    const isPoor = (result: (typeof results)[number]): boolean => [result.structure, result.clarity, result.choice, result.quality].includes("poor");
    return {
      title: "Pages as a reader sees them",
      passed: !results.some(isPoor),
      lines: [
        `${String(results.length)} pages. ${String(results.filter(isPoor).length)} with a poor mark.`,
        "",
        "| Page | Structure | Clarity | Choice | Quality |",
        "|---|---|---|---|---|",
        ...results.map((result) => `| ${result.id} | ${result.structure} | ${result.clarity} | ${result.choice} | ${result.quality} |`),
        "",
        ...results.flatMap((result) => result.fixes.filter((fix) => fix.mark !== "good").map((fix) => `- ${fix.mark}: \`${result.id}\` ${fix.place}: ${fix.fix}`)),
      ],
    };
  } finally {
    await browser.close();
    server.close();
    rmSync(shots, { recursive: true, force: true });
  }
};

const CHECKS = { answers: answersCheck, truth: truthCheck, pages: pagesCheck };
const [name, ...only] = process.argv.slice(2);
if (name !== undefined && !(name in CHECKS)) {
  process.stderr.write("usage: just docs-judge [answers|truth|pages] [question or page id...]\n");
  process.exit(2);
}
if (!existsSync(join(DIST, "llms.txt"))) {
  process.stderr.write("site/dist is missing. Run: just docs\n");
  process.exit(2);
}
const chosen = name === undefined ? Object.values(CHECKS) : [CHECKS[name as keyof typeof CHECKS]];
const sections = await Promise.all(
  chosen.map(async (check) => {
    const section = await check(only);
    process.stdout.write(`${section.passed ? "PASS" : "FAIL"} ${section.title}: ${section.lines[0] ?? ""}\n`);
    return section;
  }),
);
const report = sections.map((section) => `## ${section.title}: ${section.passed ? "pass" : "fail"}\n\n${section.lines.join("\n")}`).join("\n\n");
const unchecked = lost.length === 0 ? "" : `\n## Not checked\n\n${lost.map((line) => `- ${line}`).join("\n")}\n`;
writeFileSync(join(ROOT, "site/judge/report.md"), `# Docs judge\n\nModel: ${MODEL}. Cost: $${spent.toFixed(2)}.\n\n${report}\n${unchecked}`);
if (lost.length > 0) process.stdout.write(`FAIL ${String(lost.length)} sessions gave no verdict.\n`);
process.stdout.write(`The report is in site/judge/report.md. Cost: $${spent.toFixed(2)}.\n`);
process.exitCode = lost.length === 0 && sections.every((section) => section.passed) ? 0 : 1;
