import { createHash } from "node:crypto";
import type { SelectedContextItem } from "~/domain/context/conflicts.js";
import { contextItemLine } from "~/domain/context/context-contract.js";
import { normalizeLinearMarkup, WORK_ITEM_COMMENTS_REF, workItemImageRef, type WorkItemImage, type WorkItemLink } from "~/domain/context/work-item-content.js";
import { parseWorkItem } from "~/domain/refinement/work-item.js";

/**
 * docs/specs/benchmark.md, "Past runs". What a past run read, taken from its stored Context Contract, and
 * the comparison with what Factoree reads now. Only a past run whose whole input is still the same takes
 * part, because a trial must start from what the original run started from.
 */

const SHA = /^[0-9a-f]{40}$/;
const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * One ticket text in the form that both sources share. The delegation event of Linear renders an image as
 * its own tag and signs each upload URL, and the Linear API does neither.
 */
const comparable = (text: string): string =>
  normalizeLinearMarkup(text)
    .replace(/(https:\/\/uploads\.linear\.app\/[^\s()<>"?]+)\?[^\s()<>"]*/g, "$1")
    .replace(/!\[[^\]]*\]/g, "![]")
    .replace(/\s+/g, " ")
    .trim();

/** The hash of the ticket that a run read. The run stores it, so a benchmark can prove the whole ticket. */
export const workItemSha256 = (title: string, description: string): string => sha256(comparable(`${title}\n\n${description}`));

export interface TicketText {
  title: string;
  description: string;
}

/** The title and the description from the text of the issue reader: `# <identifier> <title>`, then the description. */
export const ticketTextOf = (content: string): TicketText => {
  const end = content.indexOf("\n");
  const heading = end < 0 ? content : content.slice(0, end);
  return { title: heading.replace(/^#\s+\S+\s*/, "").trim(), description: end < 0 ? "" : content.slice(end + 1).trim() };
};

export interface StoredContext {
  goal: string;
  /** The reference repositories, each at the commit that the run read. */
  references: Array<{ repository: string; sha: string }>;
  /** The items in contract order. */
  items: SelectedContextItem[];
}

/** Reads a stored Context Contract. The goal is free text and can hold a heading, so each section counts from the end. */
export const storedContextOf = (contract: { document: string; items: SelectedContextItem[] }): StoredContext => {
  const { document } = contract;
  const start = (heading: string): number => document.lastIndexOf(`\n${heading}\n`);
  const primary = start("## Primary repository");
  const references = start("## Reference repositories");
  const selected = start("## Selected context");
  const goalStart = document.indexOf("\n## Goal\n");
  if (goalStart < 0 || primary < 0 || references < 0 || selected < 0) throw new Error("The stored Context Contract has an unknown form.");
  const position = new Map(contract.items.map((item) => [item, document.indexOf(contextItemLine(item), selected)]));
  return {
    goal: document.slice(goalStart + "\n## Goal\n".length, primary).trim(),
    references: [...document.slice(references, selected).matchAll(/^- (\S+) at ([0-9a-f]{40}) — /gm)].map((match) => ({ repository: match[1]!, sha: match[2]! })),
    items: [...contract.items].sort((left, right) => position.get(left)! - position.get(right)!),
  };
};

/** What Factoree reads of the ticket now, up to the moment of the original delegation. */
export interface CurrentTicket extends TicketText {
  comments: string | null;
  images: ReadonlyArray<Pick<WorkItemImage, "n" | "sha256">>;
  links: ReadonlyArray<Pick<WorkItemLink, "ref" | "sha256">>;
}

/** How one stored item reads now: its hash, or null when its source no longer answers. */
export type ItemReader = (item: SelectedContextItem) => Promise<string | null>;

/** The name of an item as the page shows it. */
const nameOf = (item: SelectedContextItem): string =>
  item.reference.ref.startsWith("linear:link:") ? `the link ${item.reference.ref.slice("linear:link:".length)}` : `the context item ${item.reference.path ?? item.reference.ref}`;

/**
 * Why the input of a past run is no longer the original one, or null when it is. `ticketSha256` is the hash
 * that the run stored of the whole ticket. A run from before it proves its goal only, so a ticket with
 * any other section is then refused. A section that a person removed since then leaves no trace.
 */
export const changedInput = async (stored: StoredContext, ticketSha256: string | null, current: CurrentTicket, kinds: ReadonlyMap<string, string>, read: ItemReader): Promise<string | null> => {
  const parsed = parseWorkItem({ issueId: null, title: current.title, description: current.description, url: null, labels: [] });
  const wholeTicket = ticketSha256 !== null && ticketSha256 === workItemSha256(current.title, current.description);
  if (comparable(parsed.goal) !== comparable(stored.goal) || (ticketSha256 !== null && !wholeTicket)) return "The text of the ticket changed after the run.";
  if (!wholeTicket && parsed.constraints.length > 0) return "The ticket has constraints, and the run stored no hash of them.";
  // The goal does not hold these sections, so its comparison says nothing about them.
  if (!wholeTicket && parsed.acceptanceCriteria.length > 0) return "The ticket has acceptance criteria, and the run stored no hash of them.";
  if (!wholeTicket && parsed.openQuestions.some((question) => !parsed.goal.includes(question))) return "The ticket has open questions, and the run stored no hash of them.";

  const frozenImages = stored.items.filter((item) => item.reference.ref.startsWith("linear:image:"));
  if (frozenImages.length !== current.images.length) return "The images of the ticket changed after the run.";
  if (!stored.items.some((item) => item.reference.ref === WORK_ITEM_COMMENTS_REF) && current.comments !== null) return "The comments of the ticket changed after the run.";

  for (const item of stored.items) {
    const { ref, sourceId, sha } = item.reference;
    const known = item.contentSha256;
    if (sourceId === "linear") {
      if (ref.startsWith("linear:issue:")) continue;
      if (ref.startsWith("linear:decision:")) return "A person answered a question of the run.";
      if (ref.startsWith("linear:reference:")) {
        if (wholeTicket) continue;
        return "The ticket has references, and the run stored no hash of them.";
      }
      if (ref === WORK_ITEM_COMMENTS_REF) {
        if (current.comments !== null && known !== null && sha256(current.comments) === known) continue;
        return "The comments of the ticket changed after the run.";
      }
      const image = current.images.find((candidate) => workItemImageRef(candidate.n) === ref);
      if (image !== undefined) {
        if (image.sha256 === item.sourceVersion) continue;
        return `The image ${String(image.n)} of the ticket changed after the run.`;
      }
    }
    const link = current.links.find((candidate) => candidate.ref === ref);
    if (link !== undefined && known !== null) {
      if (link.sha256 === known) continue;
      return `The content of ${nameOf(item)} changed after the run.`;
    }
    // The worker checks out each repository at the commit of the run, so its files are the same.
    if (sourceId === "repository" && sha !== null && SHA.test(sha)) continue;
    const kind = kinds.get(sourceId);
    if (kind === "github_repository" && SHA.test(item.sourceVersion)) continue;
    const frozen = kind === "llms_txt" ? item.sourceVersion : known;
    if (frozen === null || frozen === "") return `The run stored no hash and no commit of ${nameOf(item)}.`;
    const now = await read(item);
    if (now === null) return `Factoree can no longer read ${nameOf(item)}.`;
    if (now !== frozen) return `The content of ${nameOf(item)} changed after the run.`;
  }
  return null;
};
