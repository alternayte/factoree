import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * docs/specs/operations-and-key-rotation.md. The master keys of a process: one key, or the
 * current key first and the previous key after it while FACTOREE_MASTER_KEY_PREVIOUS is set.
 * Encryption uses the first key. Decryption tries each key in order.
 */
export type MasterKeys = string | readonly string[];

const toKey = (keyHex: string): Buffer => {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error("FACTOREE_MASTER_KEY must be 32 bytes of hexadecimal");
  }
  return Buffer.from(keyHex, "hex");
};

const listOf = (keys: MasterKeys): readonly string[] => (typeof keys === "string" ? [keys] : keys);

/** The key that encrypts. */
export const currentKey = (keys: MasterKeys): string => {
  const key = listOf(keys)[0];
  if (key === undefined) throw new Error("no master key is configured");
  return key;
};

/** Every configured key, the current key first. */
export const allKeys = (keys: MasterKeys): readonly string[] => listOf(keys);

/** The key id: the first 8 hex characters of the SHA-256 of the 32 key bytes (DI-21.321). */
export const keyIdOf = (keyHex: string): string => createHash("sha256").update(toKey(keyHex)).digest("hex").slice(0, 8);

/** The key id that a v2 cipher text names, or null for v1 cipher text, which names none. */
export const cipherKeyId = (value: string): string | null => {
  const [version, keyId] = value.split(".");
  return version === "v2" && keyId !== undefined ? keyId : null;
};

/** No configured key opens the cipher text. The message names the key id of the row and of each key. */
export class MasterKeyMismatchError extends Error {
  constructor(
    readonly rowKeyId: string | null,
    readonly configuredKeyIds: readonly string[],
  ) {
    super(
      `no configured master key opens this credential: it was encrypted under key id ${rowKeyId ?? "unknown (v1 cipher text names no key id)"}, ` +
        `and the configured key ids are ${configuredKeyIds.join(", ")}. ` +
        "Set FACTOREE_MASTER_KEY to the key of that id, or set it as FACTOREE_MASTER_KEY_PREVIOUS and run factoree rotate-key.",
    );
    this.name = "MasterKeyMismatchError";
  }
}

/** `v2.<key id>.<iv>.<tag>.<body>` under the current key. */
export const encryptSecret = (plaintext: string, keys: MasterKeys): string => {
  const keyHex = currentKey(keys);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", toKey(keyHex), iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v2", keyIdOf(keyHex), iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
};

interface ParsedCipher {
  keyId: string | null;
  iv: Buffer;
  tag: Buffer;
  body: Buffer;
}

const parse = (value: string): ParsedCipher => {
  const parts = value.split(".");
  if (parts[0] === "v1" && parts.length === 4 && parts.slice(1).every((part) => part.length > 0)) {
    return { keyId: null, iv: Buffer.from(parts[1]!, "base64"), tag: Buffer.from(parts[2]!, "base64"), body: Buffer.from(parts[3]!, "base64") };
  }
  if (parts[0] === "v2" && parts.length === 5 && /^[0-9a-f]{8}$/.test(parts[1]!) && parts.slice(2).every((part) => part.length > 0)) {
    return { keyId: parts[1]!, iv: Buffer.from(parts[2]!, "base64"), tag: Buffer.from(parts[3]!, "base64"), body: Buffer.from(parts[4]!, "base64") };
  }
  throw new Error("unsupported cipher text format");
};

const open = (cipher: ParsedCipher, keyHex: string): string | null => {
  try {
    const decipher = createDecipheriv("aes-256-gcm", toKey(keyHex), cipher.iv);
    decipher.setAuthTag(cipher.tag);
    return Buffer.concat([decipher.update(cipher.body), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
};

/**
 * Reads `v1` and `v2` cipher text. A v2 row names its key, so only that key is tried. A v1 row
 * names none, so each key is tried in order. With no key that opens it, MasterKeyMismatchError.
 */
export const decryptSecret = (value: string, keys: MasterKeys): string => {
  const cipher = parse(value);
  const configured = allKeys(keys).map((keyHex) => ({ keyHex, id: keyIdOf(keyHex) }));
  for (const key of configured) {
    if (cipher.keyId !== null && cipher.keyId !== key.id) continue;
    const plaintext = open(cipher, key.keyHex);
    if (plaintext !== null) return plaintext;
  }
  throw new MasterKeyMismatchError(cipher.keyId, configured.map((key) => key.id));
};
