import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { allKeys, type MasterKeys } from "~/domain/policy/crypto.js";

/**
 * docs/specs/s3-object-store.md. The evidence kinds that get an open link: Linear and GitHub fetch
 * an image through their own servers with no Factoree session, so only an open link renders it.
 * A trace holds request data, so it never gets one.
 */
export const OPEN_LINK_KINDS: ReadonlySet<string> = new Set(["screenshot", "video"]);

/** The kinds that the product's Evidence retention deletes from the object store. */
export const RETAINED_KINDS: readonly string[] = ["video", "trace"];

/** The presigned GET behind /artifacts lasts this long. */
export const ARTIFACT_REDIRECT_SECONDS = 300;

/**
 * DI-21.236. The token of an open link of a row with no `open_token`: HMAC-SHA256 of the artifact
 * id under the master key text, in base64url. The HMAC key is the text, not the 32 bytes, so the
 * token depends on the letter case of the hex text (DI-21.329).
 */
export const openLinkToken = (masterKey: string, artifactId: string): string =>
  createHmac("sha256", masterKey).update(`factoree:artifact:${artifactId}`).digest("base64url");

/** DI-21.329. The key text as given, in lower case and in upper case, each once. */
export const keyTextVariants = (keyHex: string): string[] => [...new Set([keyHex, keyHex.toLowerCase(), keyHex.toUpperCase()])];

/** docs/specs/operations-and-key-rotation.md. The open link token of a new artifact: 32 random bytes in base64url. */
export const newOpenToken = (): string => randomBytes(32).toString("base64url");

const sameToken = (expected: string, token: string): boolean => {
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * docs/specs/operations-and-key-rotation.md. True when the token opens the artifact. A row with an
 * `open_token` compares with it alone. Only a row with none falls back to the HMAC, under each
 * letter case of each configured master key (DI-21.324, DI-21.329). Each compare takes constant time.
 */
export const isOpenLinkToken = (masterKeys: MasterKeys, artifact: { id: string; openToken: string | null }, token: string): boolean => {
  if (artifact.openToken !== null) return sameToken(artifact.openToken, token);
  return allKeys(masterKeys)
    .flatMap(keyTextVariants)
    .some((key) => sameToken(openLinkToken(key, artifact.id), token));
};

const OPEN_LINK_PATH = /\/artifacts\/([0-9a-f-]{36})\/([A-Za-z0-9_-]+)$/;

/** The artifact id and the token of an open link that Factoree issued, or null for any other reference. */
export const parseOpenLink = (storageRef: string): { artifactId: string; token: string } | null => {
  const match = OPEN_LINK_PATH.exec(storageRef);
  return match === null ? null : { artifactId: match[1]!, token: match[2]! };
};

const base = (publicUrl: string): string => publicUrl.replace(/\/+$/, "");

/**
 * The link Factoree writes for one artifact: the open link with the row's `open_token` for a
 * screenshot or video, the sign-in link otherwise. No link depends on a master key (DI-21.328).
 */
export const artifactLinkOf = (publicUrl: string, artifact: { id: string; kind: string; openToken: string }): string =>
  OPEN_LINK_KINDS.has(artifact.kind)
    ? `${base(publicUrl)}/artifacts/${artifact.id}/${artifact.openToken}`
    : `${base(publicUrl)}/artifacts/${artifact.id}`;

/** A log, a trace or a document downloads; an image or a video shows. */
export const dispositionOf = (artifact: { kind: string; name: string; contentType: string }): string | null => {
  if (/^(image|video)\//.test(artifact.contentType) && OPEN_LINK_KINDS.has(artifact.kind)) return null;
  return `attachment; filename="${artifact.name.replace(/[^A-Za-z0-9._-]/g, "_")}"`;
};

/** The object key of one evidence artifact: a prefix per tenant and run. */
export const evidenceObjectKey = (tenantId: string, runId: string, id: string, name: string): string =>
  `evidence/${tenantId}/${runId}/${id}-${name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120)}`;
