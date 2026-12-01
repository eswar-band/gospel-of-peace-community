import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual, createHash } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;

export function generateTotpSecret(): string {
  const bytes = randomBytes(20);
  let bits = "";
  for (const byte of bytes) bits += byte.toString(2).padStart(8, "0");
  let encoded = "";
  for (let i = 0; i < bits.length; i += 5) encoded += BASE32[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return encoded;
}
function decodeBase32(value: string): Buffer {
  const clean = value.toUpperCase().replace(/=+$/g, "");
  let bits = "";
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error("Invalid TOTP secret");
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
export function matchingTotpCounter(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = decodeBase32(secret);
  const counter = Math.floor(now / 1000 / STEP_SECONDS);
  let matchedCounter: number | null = null;
  // Check the full drift window and select the greatest match. This makes the
  // database's monotonic counter check safe even in the rare case of collisions.
  for (const offset of [-1, 0, 1]) {
    const candidate = counter + offset;
    if (candidate < 0) continue;
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(candidate));
    const digest = createHmac("sha1", key).update(message).digest();
    const index = digest[digest.length - 1]! & 0x0f;
    const binary = ((digest[index]! & 0x7f) << 24) | ((digest[index + 1]! & 0xff) << 16) |
      ((digest[index + 2]! & 0xff) << 8) | (digest[index + 3]! & 0xff);
    const expected = Buffer.from(String(binary % 1_000_000).padStart(6, "0"));
    if (timingSafeEqual(expected, Buffer.from(code))) matchedCounter = candidate;
  }
  return matchedCounter;
}
export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  return matchingTotpCounter(secret, code, now) !== null;
}
export function encryptTotpSecret(secret: string, keyBase64: string): { ciphertext: Buffer; nonce: Buffer; tag: Buffer } {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { ciphertext, nonce, tag: cipher.getAuthTag() };
}
export function decryptTotpSecret(ciphertext: Buffer, nonce: Buffer, tag: Buffer, keyBase64: string): string {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("MFA_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
export function createRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => randomBytes(8).toString("hex").toUpperCase());
}
export function hashRecoveryCode(code: string): Buffer {
  return createHash("sha256").update(code.replace(/[-\s]/g, "").toUpperCase()).digest();
}
export function newRecoveryCodeId(): string { return randomUUID(); }
export function totpProvisioningUri(secret: string, email: string): string {
  const label = encodeURIComponent(`Gospel of Peace:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=Gospel%20of%20Peace&algorithm=SHA1&digits=6&period=30`;
}
