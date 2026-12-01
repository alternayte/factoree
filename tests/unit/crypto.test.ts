import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cipherKeyId, decryptSecret, encryptSecret, keyIdOf, MasterKeyMismatchError } from "~/domain/policy/crypto.js";

const key = "a".repeat(64);
const other = "b".repeat(64);

/** Cipher text in the format of releases before 0.29.0, which names no key. */
const v1 = (plaintext: string, keyHex: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
};

describe("secret encryption", () => {
  it("returns the original value after a round trip", () => {
    const cipher = encryptSecret("super-secret", key);
    expect(decryptSecret(cipher, key)).toBe("super-secret");
  });

  it("never stores the plaintext in the cipher text", () => {
    expect(encryptSecret("super-secret", key)).not.toContain("super-secret");
  });

  it("produces a different cipher text for the same input", () => {
    expect(encryptSecret("same", key)).not.toBe(encryptSecret("same", key));
  });

  it("rejects a modified cipher text", () => {
    const parts = encryptSecret("super-secret", key).split(".");
    const broken = [...parts.slice(0, 4), Buffer.from("tampered").toString("base64")].join(".");
    expect(() => decryptSecret(broken, key)).toThrow();
  });

  it("rejects a key of the wrong size", () => {
    expect(() => encryptSecret("value", "abcd")).toThrow();
  });
});

// docs/specs/operations-and-key-rotation.md.
describe("cipher text with a key id", () => {
  it("writes v2 with the first 8 hex characters of the SHA-256 of the key, and reads v1", () => {
    const cipher = encryptSecret("value", key);
    expect(cipher.split(".")).toHaveLength(5);
    expect(cipher.startsWith(`v2.${keyIdOf(key)}.`)).toBe(true);
    expect(cipherKeyId(cipher)).toBe(keyIdOf(key));
    expect(keyIdOf(key)).toMatch(/^[0-9a-f]{8}$/);
    expect(keyIdOf(key)).not.toBe(keyIdOf(other));
    expect(decryptSecret(v1("legacy", key), key)).toBe("legacy");
    expect(cipherKeyId(v1("legacy", key))).toBeNull();
  });

  it("encrypts with the first key and reads with either key while both are set", () => {
    const underOld = encryptSecret("old-row", other);
    const underNew = encryptSecret("new-row", [key, other]);
    expect(cipherKeyId(underNew)).toBe(keyIdOf(key));
    expect(decryptSecret(underOld, [key, other])).toBe("old-row");
    expect(decryptSecret(underNew, [key, other])).toBe("new-row");
    expect(decryptSecret(v1("legacy", other), [key, other])).toBe("legacy");
  });

  it("names the key id of the row and of each configured key when no key opens it", () => {
    const underNew = encryptSecret("value", key);
    let error: unknown;
    try {
      decryptSecret(underNew, other);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(MasterKeyMismatchError);
    expect((error as Error).message).toContain(keyIdOf(key));
    expect((error as Error).message).toContain(keyIdOf(other));
    expect(() => decryptSecret(v1("legacy", key), other)).toThrow(/v1 cipher text names no key id.*configured key ids are/);
  });
});
