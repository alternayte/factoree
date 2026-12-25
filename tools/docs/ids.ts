import { createHash } from "node:crypto";

/** A stable 40 character commit SHA for a name, so a retake shows the same one. */
export const sha = (name: string): string => createHash("sha1").update(name).digest("hex");

export const sha256 = (name: string): string => createHash("sha256").update(name).digest("hex");

/** A stable UUID for a name. */
export const uuid = (name: string): string =>
  sha256(name).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-a$4-$5");

/** The release that the demo install runs, and the sandbox image that it pins. The version is a real one, because the docs name versions too. */
export const RELEASE = { version: "0.48.0", commit: sha("factoree-release"), builtAt: "2026-12-02T09:15:00.000Z", sandboxImage: `ghcr.io/alternayte/factoree-sandbox@sha256:${sha256("sandbox-image")}` };
