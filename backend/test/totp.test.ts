import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  decryptTotpSecret, encryptTotpSecret, generateTotpSecret, hashRecoveryCode,
  matchingTotpCounter, verifyTotp
} from "../src/auth/totp.js";

function currentCode(secret: string, now: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) key.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac("sha1", Buffer.from(key)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary = ((digest[offset]! & 127) << 24) | ((digest[offset + 1]! & 255) << 16) |
    ((digest[offset + 2]! & 255) << 8) | (digest[offset + 3]! & 255);
  return String(binary % 1_000_000).padStart(6, "0");
}

describe("TOTP MFA primitives", () => {
  const key = Buffer.alloc(32, 7).toString("base64");

  it("generates a Base32 secret and verifies a current authenticator code", () => {
    const secret = generateTotpSecret();
    const now = 1_800_000_000_000;
    expect(secret).toMatch(/^[A-Z2-7]+$/);
    const code = currentCode(secret, now);
    expect(verifyTotp(secret, code, now)).toBe(true);
    expect(matchingTotpCounter(secret, code, now)).toBe(Math.floor(now / 1000 / 30));
    expect(matchingTotpCounter(secret, "000000", now)).toBeNull();
    expect(verifyTotp(secret, "000000", now)).toBe(false);
  });

  it("encrypts TOTP secrets with authenticated encryption", () => {
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret, key);
    expect(decryptTotpSecret(encrypted.ciphertext, encrypted.nonce, encrypted.tag, key)).toBe(secret);
    expect(() => decryptTotpSecret(encrypted.ciphertext, encrypted.nonce, encrypted.tag, Buffer.alloc(32, 8).toString("base64"))).toThrow();
  });

  it("hashes recovery codes consistently without storing their plaintext", () => {
    expect(hashRecoveryCode("ABCD-EFGH")).toEqual(hashRecoveryCode("abcd efgh"));
    expect(hashRecoveryCode("ABCD-EFGH")).not.toEqual(hashRecoveryCode("ABCD-EFGI"));
  });
});
