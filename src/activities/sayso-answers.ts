import type { Sandbox, SandboxRef } from "~/domain/runs/sandbox.js";
import {
  MAX_SAYSO_ANSWER_CHARACTERS,
  MAX_SAYSO_CITATIONS,
  saysoFindingKey,
  type ContestableFinding,
  type RefusedSaysoAnswer,
  type SaysoAnswer,
  type SaysoCitation,
} from "~/domain/review/sayso.js";

/** The longest path of a citation. */
const MAX_PATH_CHARACTERS = 500;

/** The largest file whose lines the gate counts. */
const MAX_CITED_FILE_BYTES = 5 * 1024 * 1024;

const plainPath = (path: string): boolean =>
  path.length > 0 &&
  path.length <= MAX_PATH_CHARACTERS &&
  !path.startsWith("/") &&
  !/[\0\r\n]/.test(path) &&
  !path.split("/").some((part) => part === "" || part === "." || part === ".." || part.toLowerCase() === ".git");

/**
 * Prints the line count of one file of the repository, or a word that says what is wrong. The path is an
 * argument, so no shell reads it as code. A symbolic link can point outside the repository, so it is no
 * place in the code.
 */
const COUNT_LINES = [
  'git --literal-pathspecs ls-files --cached --others --exclude-standard --error-unmatch -- "$1" >/dev/null 2>&1 || { echo absent; exit 0; }',
  'if [ -L "$1" ] || [ ! -f "$1" ]; then echo absent; exit 0; fi',
  `if [ "$(wc -c < "$1")" -gt ${String(MAX_CITED_FILE_BYTES)} ]; then echo large; exit 0; fi`,
  `awk 'END { print NR }' < "$1"`,
].join("\n");

const citationProblem = async (sandbox: Sandbox, ref: SandboxRef, repositoryPath: string, { path, line }: SaysoCitation): Promise<string | null> => {
  const place = JSON.stringify(`${path.slice(0, 200)}:${String(line)}`);
  if (!plainPath(path)) return `${place} is no path of a file from the root of the repository`;
  if (!Number.isInteger(line) || line < 1) return `${place} names no line`;
  const counted = await sandbox.exec(ref, { file: "sh", args: ["-c", COUNT_LINES, "sh", path], cwd: repositoryPath });
  const answer = counted.stdout.trim();
  if (counted.exitCode !== 0 || answer === "absent" || answer === "") return `${place} does not exist in the repository`;
  if (answer === "large") return `${place} is in a file that is too large to cite`;
  return line <= Number(answer) ? null : `${place} is after the last line of the file, which is ${answer}`;
};

/**
 * docs/specs/sayso-integration.md, DI-21.675. The gate for the answers of the implementer to Sayso
 * findings: the finding is one that the attempt may answer, the answer has a reason, and each citation
 * is a line that exists in the repository of the finding. The reason stays a claim: Sayso decides on it.
 * The first answer to a finding counts.
 */
export const gateSaysoAnswers = async (
  sandbox: Sandbox,
  ref: SandboxRef,
  input: { answers: readonly SaysoAnswer[]; contestable: readonly ContestableFinding[]; primaryPath: string; targets: ReadonlyArray<{ repository: string; path: string }>; redact: (text: string) => string },
): Promise<{ taken: SaysoAnswer[]; refused: RefusedSaysoAnswer[] }> => {
  const taken: SaysoAnswer[] = [];
  const refused: RefusedSaysoAnswer[] = [];
  const seen = new Set<string>();
  for (const answer of input.answers) {
    const named = input.contestable.filter((finding) => finding.finding.toUpperCase() === answer.finding.toUpperCase());
    // One target needs no repository in the answer, and neither does an id that one repository holds.
    const finding = named.find((candidate) => (candidate.repository ?? "").toLowerCase() === (answer.repository ?? "").toLowerCase()) ?? (named.length === 1 && (answer.repository === undefined || named[0]?.repository === undefined) ? named[0] : undefined);
    if (finding === undefined) {
      refused.push({ finding: input.redact(answer.finding), problem: named.length > 1 ? "more than one repository has a finding with this id, so the answer must name the repository" : "it is not a finding that you may answer" });
      continue;
    }
    const key = saysoFindingKey(finding.finding, finding.repository);
    if (seen.has(key)) continue;
    seen.add(key);
    const path = finding.repository === undefined ? input.primaryPath : input.targets.find((target) => target.repository.toLowerCase() === finding.repository?.toLowerCase())?.path;
    const reason = input.redact(answer.reason).trim().slice(0, MAX_SAYSO_ANSWER_CHARACTERS);
    let problem: string | null = null;
    if (reason === "") problem = "it has no reason";
    else if (answer.citations.length === 0) problem = "it cites no path and line";
    else if (path === undefined) problem = "its repository is no target of this run";
    const citations = answer.citations.slice(0, MAX_SAYSO_CITATIONS);
    for (const citation of citations) {
      if (problem !== null || path === undefined) break;
      const wrong = await citationProblem(sandbox, ref, path, citation);
      if (wrong !== null) problem = input.redact(wrong);
    }
    if (problem !== null) refused.push({ ...finding, problem });
    else taken.push({ ...finding, reason, citations });
  }
  return { taken, refused };
};
