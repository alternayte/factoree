import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = "src/content/docs";

/** The sections of the site, in the order of the sidebar: the directory, its label and what it answers. */
export const SECTIONS = [
  ["overview", "Overview", "What Factoree is, when it fits, and how it compares."],
  ["start", "Get started", "From an empty machine to the first pull request, in order."],
  ["concepts/run", "How it works: life of a run", "One issue from delegation to merge, one page per stage."],
  ["concepts/system", "How it works: the system", "The parts, the agents, the sandboxes and the security model."],
  ["concepts/beyond", "How it works: beyond one run", "Setup runs, change sets and the scheduled work."],
  ["guides/work", "Guides: work with runs", "What a person does with an issue, a run and a pull request."],
  ["guides/configure", "Guides: configure", "The settings of a product and of a repository, one topic per page."],
  ["guides/connect", "Guides: connect", "Linear, GitHub, sandboxes, models and other services."],
  ["guides/background", "Guides: background work", "Retros, error watch, QA sweeps, benchmarks and test reviews."],
  ["operate", "Operate", "Upgrade, back up, monitor, size and secure an install."],
  ["troubleshoot", "Troubleshoot", "Start from what you see: a state, a message or an end reason."],
  ["reference", "Reference", "Generated from the code of the release. Exact names, defaults and limits."],
];

const files = (dir) =>
  readdirSync(path.join(ROOT, dir)).filter((f) => /\.mdx?$/.test(f) && statSync(path.join(ROOT, dir, f)).isFile());

const field = (src, key) =>
  src.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))?.[1].trim().replace(/^["']|["']$/g, "") ?? "";

/** llms.txt lists every page with the URL of its Markdown copy, section by section. */
export const pageIndex = (site) => {
  const out = [
    "## How to use these docs",
    "",
    "- Each page is also Markdown at its URL with `.md` in place of the last slash. Read that copy.",
    "- The docs describe the newest release. A page that says `Since x.y.z` does not apply to an older install. `GET /version` on the API returns the release of an install.",
    "- For a failed run, start at the end reason: the page \"End reasons\" in Reference holds each reason, its meaning and what to do.",
    `- The HTTP API reference is at ${site}/reference/api/ and the OpenAPI document is at ${site}/openapi.json.`,
    "- The source is needed only to change Factoree: https://github.com/alternayte/factoree",
    "",
    "## Pages",
  ];
  for (const [dir, label, purpose] of SECTIONS) {
    let names;
    try {
      names = files(dir);
    } catch {
      continue;
    }
    const pages = names.map((f) => {
      const src = readFileSync(path.join(ROOT, dir, f), "utf8");
      const order = Number(src.match(/^\s+order:\s*(\d+)/m)?.[1] ?? 999);
      return { order, title: field(src, "title"), description: field(src, "description"), slug: `${dir}/${f.replace(/\.mdx?$/, "")}`.replace(/\/index$/, "") };
    });
    pages.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    out.push("", `### ${label}`, "", purpose, "");
    for (const p of pages) out.push(`- [${p.title}](${site}/${p.slug}.md): ${p.description}`);
  }
  return out.join("\n");
};
