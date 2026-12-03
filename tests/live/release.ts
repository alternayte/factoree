/**
 * docs/specs/live-matrix.md, DI-21.399. A pass fills a row of docs/build/live-matrix.md only when
 * `GET /version` names a tagged release or release candidate, and its commit is the commit of that
 * tag. A pass on a branch build proves the branch, not a release.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { InstallVersion } from "./factoree-api.js";

const run = promisify(execFile);

/** A release `1.2.3` or a release candidate `1.2.3-rc.4`, as the release workflow tags them `v…`. */
const RELEASE = /^\d+\.\d+\.\d+(-rc\.\d+)?$/;

export interface ReleaseVerdict {
  tagged: boolean;
  /** Why the build is no tagged release, or the tag it matches. */
  reason: string;
}

/** The commit of a tag on origin, peeled through an annotated tag, or null when no such tag exists. */
const tagCommit = async (tag: string): Promise<string | null> => {
  const { stdout } = await run("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]);
  const lines = stdout.trim().split("\n").filter((line) => line !== "");
  const peeled = lines.find((line) => line.endsWith("^{}"));
  const plain = lines.find((line) => line.endsWith(`refs/tags/${tag}`));
  return (peeled ?? plain)?.split("\t")[0] ?? null;
};

export const releaseVerdict = async (installed: InstallVersion): Promise<ReleaseVerdict> => {
  if (!RELEASE.test(installed.version)) {
    return { tagged: false, reason: `the install runs ${installed.version}, which is no release or release candidate` };
  }
  const tag = `v${installed.version}`;
  const commit = await tagCommit(tag);
  if (commit === null) return { tagged: false, reason: `origin has no tag ${tag}` };
  if (commit !== installed.commit) {
    return { tagged: false, reason: `the install runs commit ${installed.commit}, and ${tag} is commit ${commit}` };
  }
  return { tagged: true, reason: `${tag} at ${commit}` };
};


/** Orders two releases: by their numbers, and a release after each of its candidates. */
export const compareTagged = (a: string, b: string): number => {
  const parts = (version: string): number[] => {
    const [core = "", candidate] = version.split("-rc.");
    return [...core.split(".").map(Number), candidate === undefined ? Number.MAX_SAFE_INTEGER : Number(candidate)];
  };
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
};

/** The newest release or release candidate that origin tags, without its `v`, or null. */
export const newestTaggedVersion = async (): Promise<string | null> => {
  const { stdout } = await run("git", ["ls-remote", "--tags", "origin", "refs/tags/v*"]);
  const versions = stdout
    .split("\n")
    .map((line) => line.split("\t")[1]?.replace(/^refs\/tags\/v/, "").replace(/\^\{\}$/, "") ?? "")
    .filter((version) => RELEASE.test(version));
  return [...new Set(versions)].sort(compareTagged).at(-1) ?? null;
};
