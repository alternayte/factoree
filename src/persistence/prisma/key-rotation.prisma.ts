import type { Prisma } from "@prisma/client";
import type { FactoreePrismaClient } from "./client.js";
import { keyTextVariants, openLinkToken, parseOpenLink } from "~/domain/evidence/artifact-links.js";
import { cipherKeyId, decryptSecret, encryptSecret, keyIdOf } from "~/domain/policy/crypto.js";

/**
 * docs/specs/operations-and-key-rotation.md. Every cipher column of prisma/schema.prisma, by
 * model. `factoree rotate-key` re-encrypts exactly these. tests/unit/key-rotation-coverage.test.ts
 * reads the schema and fails when a field that ends in `Cipher` is missing here.
 */
export const CIPHER_COLUMNS = {
  LinearInstallation: ["accessTokenCipher", "refreshTokenCipher"],
  SandboxProvider: ["apiKeyCipher"],
  ProductSecret: ["valueCipher"],
  InstallSettings: [
    "githubAppClientSecretCipher",
    "githubAppPrivateKeyCipher",
    "githubWebhookSecretCipher",
    "linearClientSecretCipher",
    "linearWebhookSecretCipher",
    "sandboxRegistryTokenCipher",
    "transcriptS3SecretKeyCipher",
    "exaApiKeyCipher",
    "selfRetroCredentialCipher",
    "saysoServiceKeyCipher",
  ],
} as const satisfies Record<string, readonly string[]>;

type CipherModel = keyof typeof CIPHER_COLUMNS;

type CipherRow = { id: string } & Record<string, string | null>;

/** The part of a Prisma model delegate that the rotation uses, the same for each cipher model. */
interface CipherTable {
  findMany(args: { select: Record<string, true>; orderBy: { id: "asc" } }): Promise<CipherRow[]>;
  findUnique(args: { where: { id: string }; select: Record<string, true> }): Promise<CipherRow | null>;
  updateMany(args: { where: Record<string, string>; data: Record<string, string> }): Promise<{ count: number }>;
}

const tableOf = (tx: Prisma.TransactionClient, model: CipherModel): CipherTable => {
  switch (model) {
    case "LinearInstallation":
      return tx.linearInstallation as unknown as CipherTable;
    case "SandboxProvider":
      return tx.sandboxProvider as unknown as CipherTable;
    case "ProductSecret":
      return tx.productSecret as unknown as CipherTable;
    case "InstallSettings":
      return tx.installSettings as unknown as CipherTable;
  }
};

export interface RotationKeys {
  /** FACTOREE_MASTER_KEY, the new key. */
  current: string;
  /** FACTOREE_MASTER_KEY_PREVIOUS, the old key. */
  previous: string;
}

export interface RotationReport {
  currentKeyId: string;
  previousKeyId: string;
  /** Rows re-encrypted per `<Model>.<field>`, every cipher column listed, 0 included. */
  columns: Array<{ column: string; changed: number }>;
  /** stored_artifact rows whose empty open_token got the HMAC of the old key. */
  openTokensFilled: number;
  /** DI-21.329. The letter case of the old key text whose HMAC filled the tokens, or null when none was filled. */
  openTokenKeyText: KeyTextCase | null;
  /** auth_session rows deleted. */
  sessionsDeleted: number;
  /** auth_account rows whose sign-in tokens were cleared. */
  accountsCleared: number;
  /** The sum of every count above. */
  changed: number;
}

export type KeyTextCase = "as given" | "in lower case" | "in upper case";

const caseOf = (given: string, variant: string): KeyTextCase =>
  variant === given ? "as given" : variant === given.toLowerCase() ? "in lower case" : "in upper case";

/**
 * DI-21.329. Fills each empty `open_token` with the token of the link that Factoree posted before
 * 0.29.0: the HMAC of the artifact id under the old key text. That HMAC depends on the letter case
 * of the text, so the case comes from the links already issued: every open link in an evidence
 * `storageRef` of a row with no token must match one case form of the old key, and that form fills
 * every row. A row with no issued link gets the same form, so a link outside the evidence table
 * still opens if the key was given in its original case. When no form matches every issued link,
 * the old key is not the key that signed them, and the rotation stops with no row changed.
 */
const fillOpenTokens = async (tx: Prisma.TransactionClient, previous: string): Promise<{ filled: number; keyText: KeyTextCase | null }> => {
  const pending = new Set((await tx.storedArtifact.findMany({ where: { openToken: null }, select: { id: true } })).map((row) => row.id));
  if (pending.size === 0) return { filled: 0, keyText: null };
  const issued: Array<{ artifactId: string; token: string }> = [];
  for (const row of await tx.evidence.findMany({ where: { storageRef: { contains: "/artifacts/" } }, select: { storageRef: true } })) {
    const link = row.storageRef === null ? null : parseOpenLink(row.storageRef);
    if (link !== null && pending.has(link.artifactId)) issued.push(link);
  }
  const variant = keyTextVariants(previous).find((text) => issued.every((link) => openLinkToken(text, link.artifactId) === link.token));
  if (variant === undefined) {
    throw new Error(
      `${String(issued.length)} open link(s) that Factoree posted before 0.29.0 match no letter case of FACTOREE_MASTER_KEY_PREVIOUS ` +
        `(key id ${keyIdOf(previous)}, tried as given, in lower case and in upper case). It is not the key that signed them.`,
    );
  }
  const ids = [...pending].sort();
  let filled = 0;
  for (let start = 0; start < ids.length; start += OPEN_TOKEN_BATCH) {
    const batch = ids.slice(start, start + OPEN_TOKEN_BATCH);
    const tokens = batch.map((id) => openLinkToken(variant, id));
    filled += await tx.$executeRaw`
      UPDATE "stored_artifact" AS artifact SET "open_token" = filled.token
      FROM unnest(${batch}::text[], ${tokens}::text[]) AS filled(id, token)
      WHERE artifact."id" = filled.id AND artifact."open_token" IS NULL`;
  }
  return { filled, keyText: caseOf(previous, variant) };
};

/** A row that changes while the rotation reads it is read again this many times. */
const MAX_ROW_ATTEMPTS = 5;
const OPEN_TOKEN_BATCH = 1000;

/** The failed read of one cell, with the table, the column and the row, and never the value. */
export class RotationReadError extends Error {
  constructor(column: string, id: string, cause: unknown) {
    super(`${column} of row ${id}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = "RotationReadError";
  }
}

const rotateRow = (
  row: CipherRow,
  model: CipherModel,
  keys: RotationKeys,
  currentKeyId: string,
): { where: Record<string, string>; data: Record<string, string> } => {
  const where: Record<string, string> = { id: row.id };
  const data: Record<string, string> = {};
  for (const field of CIPHER_COLUMNS[model]) {
    const value = row[field];
    if (value === null || value === undefined || cipherKeyId(value) === currentKeyId) continue;
    let plaintext: string;
    try {
      plaintext = decryptSecret(value, [keys.current, keys.previous]);
    } catch (error) {
      throw new RotationReadError(`${model}.${field}`, row.id, error);
    }
    where[field] = value;
    data[field] = encryptSecret(plaintext, keys.current);
  }
  return { where, data };
};

/**
 * docs/specs/operations-and-key-rotation.md. Re-encrypts every cipher column under the current
 * key in one transaction, fills each empty `open_token` with the HMAC that the old key gives
 * (DI-21.236), and, when anything changed, ends every browser session and clears the encrypted
 * sign-in tokens. A cell already under the current key is skipped, so a second run changes nothing.
 * Each update names the old cipher text, so a credential that the API or the worker writes during
 * the rotation is read again and not overwritten.
 */
export const rotateMasterKey = async (prisma: FactoreePrismaClient, keys: RotationKeys): Promise<RotationReport> => {
  const currentKeyId = keyIdOf(keys.current);
  const previousKeyId = keyIdOf(keys.previous);
  return prisma.$transaction(
    async (tx) => {
      const columns: RotationReport["columns"] = [];
      for (const model of Object.keys(CIPHER_COLUMNS) as CipherModel[]) {
        const table = tableOf(tx, model);
        const select: Record<string, true> = { id: true };
        for (const field of CIPHER_COLUMNS[model]) select[field] = true;
        const counts = new Map<string, number>(CIPHER_COLUMNS[model].map((field) => [field, 0]));
        for (const first of await table.findMany({ select, orderBy: { id: "asc" } })) {
          let row: CipherRow | null = first;
          for (let attempt = 1; row !== null; attempt += 1) {
            const { where, data } = rotateRow(row, model, keys, currentKeyId);
            if (Object.keys(data).length === 0) break;
            if ((await table.updateMany({ where, data })).count === 1) {
              for (const field of Object.keys(data)) counts.set(field, (counts.get(field) ?? 0) + 1);
              break;
            }
            if (attempt === MAX_ROW_ATTEMPTS) throw new Error(`${model} row ${row.id} changed ${String(MAX_ROW_ATTEMPTS)} times during the rotation`);
            row = await table.findUnique({ where: { id: row.id }, select });
          }
        }
        for (const field of CIPHER_COLUMNS[model]) columns.push({ column: `${model}.${field}`, changed: counts.get(field) ?? 0 });
      }

      const openTokens = await fillOpenTokens(tx, keys.previous);
      const openTokensFilled = openTokens.filled;

      const rotated = columns.reduce((sum, column) => sum + column.changed, 0) + openTokensFilled;
      let sessionsDeleted = 0;
      let accountsCleared = 0;
      // The better-auth secret derives from the master key, so a rotation ends every cookie and
      // leaves the encrypted sign-in tokens unreadable. A run that changed nothing changed no key.
      if (rotated > 0) {
        sessionsDeleted = (await tx.session.deleteMany({})).count;
        accountsCleared = (
          await tx.account.updateMany({
            where: { OR: [{ accessToken: { not: null } }, { refreshToken: { not: null } }, { idToken: { not: null } }] },
            data: { accessToken: null, refreshToken: null, idToken: null },
          })
        ).count;
      }
      return {
        currentKeyId,
        previousKeyId,
        columns,
        openTokensFilled,
        openTokenKeyText: openTokens.keyText,
        sessionsDeleted,
        accountsCleared,
        changed: rotated + sessionsDeleted + accountsCleared,
      };
    },
    { maxWait: 30_000, timeout: 15 * 60_000 },
  );
};

/** The lines that `factoree rotate-key` prints: one count per table and column, and never a value. */
export const formatRotationReport = (report: RotationReport): string =>
  [
    `factoree rotate-key: from key id ${report.previousKeyId} to key id ${report.currentKeyId}`,
    ...report.columns.map((column) => `  ${column.column}: ${String(column.changed)} row(s) re-encrypted`),
    `  stored_artifact.open_token: ${String(report.openTokensFilled)} row(s) filled` +
      (report.openTokenKeyText === null ? "" : ` with the HMAC of the old key text ${report.openTokenKeyText}`),
    `  auth_session: ${String(report.sessionsDeleted)} row(s) deleted`,
    `  auth_account.accessToken, refreshToken, idToken: ${String(report.accountsCleared)} row(s) cleared`,
    `factoree rotate-key: ${String(report.changed)} change(s) in total`,
  ].join("\n");
