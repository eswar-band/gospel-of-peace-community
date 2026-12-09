import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";
import { hashPassword, hashOpaqueToken, parseSessionCookie } from "../src/auth/auth-service.js";
import { encryptTotpSecret } from "../src/auth/totp.js";


function currentTotpCode(secret: string, now: number): string {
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

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3001,
  logLevel: "silent",
  databaseSsl: false,
  authPublicBaseUrl: "https://church.example.org",
  emailOutboxEncryptionKey: Buffer.alloc(32, 7).toString("base64")
};

describe("authentication primitives", () => {
  it("hashes passwords with Argon2id and verifies the correct password", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    await expect(import("../src/auth/auth-service.js").then(m => m.verifyPassword(passwordHash, "a-long-test-password-123"))).resolves.toBe(true);
    await expect(import("../src/auth/auth-service.js").then(m => m.verifyPassword(passwordHash, "wrong-password"))).resolves.toBe(false);
    expect(passwordHash).not.toContain("a-long-test-password-123");
  });

  it("hashes opaque tokens before persistence", () => {
    expect(hashOpaqueToken("example-token")).toHaveLength(32);
    expect(hashOpaqueToken("example-token").equals(hashOpaqueToken("different-token"))).toBe(false);
  });

  it("parses only a well-formed session cookie", () => {
    const token = "A".repeat(43);
    expect(parseSessionCookie(`other=value; gpc_session=${token}`)).toBe(token);
    expect(parseSessionCookie("gpc_session=bad token")).toBeNull();
    expect(parseSessionCookie(undefined)).toBeNull();
  });
});

describe("authentication routes", () => {
  it("validates registration input and does not create an account for weak passwords", async () => {
    const query = vi.fn();
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { origin: "https://church.example.org" },
      payload: { email: "person@example.org", password: "short" }
    });
    expect(response.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns a safe unavailable response until database and email delivery are configured", async () => {
    const app = await buildApp({ config });
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { origin: "https://church.example.org" },
      payload: { email: "person@example.org", password: "a-long-test-password-123" }
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: "Authentication Unavailable",
      message: "Authentication is not configured."
    });
    await app.close();
  });

  it("creates a pending account and sends a verification link without returning the token", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("SELECT id FROM public.users")) return { rows: [] };
      return { rows: [{ id: "user-1" }] };
    });
    const sendVerificationEmail = vi.fn().mockResolvedValue(undefined);
    const sendPasswordResetEmail = vi.fn().mockResolvedValue(undefined);
    const sendLoginSecurityAlert = vi.fn().mockResolvedValue(undefined);
    const app = await buildApp({
      config,
      authDatabase: { query },
      emailDelivery: { sendVerificationEmail, sendPasswordResetEmail, sendLoginSecurityAlert }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      headers: { origin: "https://church.example.org" },
      payload: { email: "Person@Example.org", password: "a-long-test-password-123" }
    });
    expect(response.statusCode).toBe(202);
    expect(response.body).not.toContain("token");
    expect(sendVerificationEmail).toHaveBeenCalledOnce();
    expect(sendLoginSecurityAlert).not.toHaveBeenCalled();
    expect(sendVerificationEmail.mock.calls[0]?.[0].email).toBe("person@example.org");
    expect(sendVerificationEmail.mock.calls[0]?.[0].verificationUrl).toContain("/verify-email?token=");
    await app.close();
  });

  it("sets an HttpOnly session cookie after a verified account signs in", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return { rows: [{ id: "user-1", password_hash: passwordHash, status: "active", email_verified_at: new Date(), is_super_admin: false, mfa_enabled_at: null, secret_ciphertext: null, secret_nonce: null, secret_tag: null, locked_until: null }] };
      }
      return { rows: [] };
    });
    const transactionQuery = vi.fn(async (sql: string) => {
      if (sql.includes("SELECT status, email_verified_at, password_hash")) {
        return { rows: [{ status: "active", email_verified_at: new Date(), password_hash: passwordHash }] };
      }
      if (sql.includes("SELECT EXISTS")) return { rows: [{ is_super_admin: false }] };
      return { rows: [] };
    });
    const app = await buildApp({
      config,
      authDatabase: {
        query,
        connect: async () => ({ query: transactionQuery, release: vi.fn() })
      }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: { email: "person@example.org", password: "a-long-test-password-123" }
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["set-cookie"]).toContain("gpc_session=");
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
    expect(response.headers["set-cookie"]).toContain("SameSite=Lax");
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("FROM public.users"),
      ["user-1"]
    );
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO public.user_sessions"),
      expect.any(Array)
    );
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE public.users SET last_login_at"),
      ["user-1"]
    );
    await app.close();
  });
  it("records failed password attempts and applies a bounded account lockout", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const transactionStatements: string[] = [];

    const transactionQuery = vi.fn(async (sql: string) => {
      transactionStatements.push(sql);

      if (sql.includes("INSERT INTO public.user_auth_security")) {
        return {
          rows: [{
            locked_until: new Date(Date.now() + 900000),
            newly_locked: true
          }]
        };
      }

      return { rows: [] };
    });

    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return {
          rows: [{
            id: "user-lock-1",
            email: "person@example.org",
            password_hash: passwordHash,
            status: "active",
            email_verified_at: new Date(),
            is_super_admin: false,
            mfa_enabled_at: null,
            secret_ciphertext: null,
            secret_nonce: null,
            secret_tag: null,
            locked_until: null
          }]
        };
      }

      return { rows: [] };
    });

    const release = vi.fn();

    const app = await buildApp({
      config,
      authDatabase: {
        query,
        connect: async () => ({
          query: transactionQuery,
          release
        })
      }
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: {
        email: "person@example.org",
        password: "incorrect-password"
      }
    });

    expect(response.statusCode).toBe(401);
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("interval '15 minutes'"),
      ["user-lock-1"]
    );
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO public.email_outbox"),
      expect.arrayContaining([
        expect.any(String),
        "login_lockout",
        expect.any(String),
        expect.any(Buffer),
        expect.any(Buffer),
        expect.any(Buffer)
      ])
    );
    expect(transactionStatements).toContain("BEGIN");
    expect(transactionStatements).toContain("COMMIT");
    expect(release).toHaveBeenCalledOnce();

    await app.close();
  });

  it("rolls back a Super Admin lockout when its mandatory audit event fails", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const transactionStatements: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionStatements.push(sql);

      if (sql.includes("INSERT INTO public.user_auth_security")) {
        return {
          rows: [{
            locked_until: new Date(Date.now() + 900000),
            newly_locked: true
          }]
        };
      }

      if (sql.includes("INSERT INTO public.audit_logs")) {
        throw new Error("Simulated audit database failure");
      }

      return { rows: [] };
    });

    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return {
          rows: [{
            id: "super-admin-1",
            email: "admin@example.org",
            password_hash: passwordHash,
            status: "active",
            email_verified_at: new Date(),
            is_super_admin: true,
            mfa_enabled_at: null,
            secret_ciphertext: null,
            secret_nonce: null,
            secret_tag: null,
            locked_until: null
          }]
        };
      }

      return { rows: [] };
    });

    const release = vi.fn();
    const app = await buildApp({
      config,
      authDatabase: {
        query,
        connect: async () => ({
          query: transactionQuery,
          release
        })
      }
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: {
        email: "admin@example.org",
        password: "incorrect-password"
      }
    });

    expect(response.statusCode).toBe(500);
    expect(transactionStatements).toContain("BEGIN");
    expect(transactionStatements).toContain("ROLLBACK");
    expect(transactionStatements).not.toContain("COMMIT");
    expect(transactionStatements.some(sql =>
      sql.includes("INSERT INTO public.email_outbox")
    )).toBe(false);
    expect(release).toHaveBeenCalledOnce();

    await app.close();
  });

  it("rolls back a Super Admin lockout when the configured security email cannot be queued", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const transactionStatements: string[] = [];

    const transactionQuery = vi.fn(async (sql: string) => {
      transactionStatements.push(sql);

      if (sql.includes("INSERT INTO public.user_auth_security")) {
        return {
          rows: [{
            locked_until: new Date(Date.now() + 900000),
            newly_locked: true
          }]
        };
      }

      if (sql.includes("INSERT INTO public.email_outbox")) {
        throw new Error("Simulated email outbox failure");
      }

      return { rows: [] };
    });

    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return {
          rows: [{
            id: "super-admin-1",
            email: "admin@example.org",
            password_hash: passwordHash,
            status: "active",
            email_verified_at: new Date(),
            is_super_admin: true,
            mfa_enabled_at: null,
            secret_ciphertext: null,
            secret_nonce: null,
            secret_tag: null,
            locked_until: null
          }]
        };
      }

      return { rows: [] };
    });

    const release = vi.fn();
    const app = await buildApp({
      config,
      authDatabase: {
        query,
        connect: async () => ({
          query: transactionQuery,
          release
        })
      }
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: {
        email: "admin@example.org",
        password: "incorrect-password"
      }
    });

    expect(response.statusCode).toBe(500);
    expect(transactionStatements).toContain("BEGIN");
    expect(transactionStatements).toContain("ROLLBACK");
    expect(transactionStatements).not.toContain("COMMIT");
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO public.audit_logs"),
      expect.any(Array)
    );
    expect(transactionQuery).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO public.email_outbox"),
      expect.any(Array)
    );
    const outboxInsertIndex = transactionStatements.findIndex(
      sql => sql.includes("INSERT INTO public.email_outbox")
    );
    const rollbackIndex = transactionStatements.indexOf("ROLLBACK");

    expect(outboxInsertIndex).toBeGreaterThan(-1);
    expect(rollbackIndex).toBeGreaterThan(outboxInsertIndex);
    expect(release).toHaveBeenCalledOnce();

    await app.close();
  });

  it("rejects a previously accepted TOTP time-step using an atomic database compare-and-set", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const key = Buffer.alloc(32, 9).toString("base64");
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, key);
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return { rows: [{
          id: "admin-1", password_hash: passwordHash, status: "active",
          email_verified_at: new Date(), is_super_admin: true, mfa_enabled_at: new Date(), locked_until: null,
          secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag
        }] };
      }
      if (sql.includes("SELECT status, email_verified_at, password_hash")) {
        return { rows: [{ status: "active", email_verified_at: new Date(), password_hash: passwordHash }] };
      }
      if (sql.includes("SELECT EXISTS")) return { rows: [{ is_super_admin: true }] };
      if (sql.includes("FROM public.user_mfa")) {
        return { rows: [{
          enabled_at: new Date(), secret_ciphertext: encrypted.ciphertext,
          secret_nonce: encrypted.nonce, secret_tag: encrypted.tag
        }] };
      }
      // No row means the counter is equal to or older than the stored counter.
      if (sql.includes("UPDATE public.user_mfa SET last_totp_counter")) return { rows: [] };
      return { rows: [] };
    });
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: key },
      authDatabase: {
        query,
        connect: async () => ({ query, release: vi.fn() })
      }
    });
    const response = await app.inject({
      method: "POST", url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: {
        email: "admin@example.org",
        password: "a-long-test-password-123",
        totpCode: currentTotpCode(secret, Date.now())
      }
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe("MFA Required");
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("last_totp_counter < $2"),
      expect.arrayContaining(["admin-1", expect.any(Number)])
    );
    await app.close();
  });

  it("rejects an in-flight MFA login when an administrator reset the factor before session issuance", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const key = Buffer.alloc(32, 9).toString("base64");
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, key);
    let transactionNumber = 0;
    const transactionStatements: string[][] = [];
    const connect = async () => {
      const currentTransaction = ++transactionNumber;
      const statements: string[] = [];
      transactionStatements.push(statements);
      const transactionQuery = vi.fn(async (sql: string) => {
        statements.push(sql);
        if (currentTransaction === 1 && sql.includes("SELECT status, email_verified_at, password_hash")) {
          return { rows: [{ status: "active", email_verified_at: new Date(), password_hash: passwordHash }] };
        }
        if (currentTransaction === 1 && sql.includes("SELECT EXISTS")) {
          return { rows: [{ is_super_admin: true }] };
        }
        if (currentTransaction === 1 && sql.includes("FROM public.user_mfa")) {
          // Simulate the reset committing before this login obtains the user lock.
          return { rows: [{ enabled_at: null, secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag }] };
        }
        if (currentTransaction === 2 && sql.includes("INSERT INTO public.user_auth_security")) {
          return { rows: [{ locked_until: null, newly_locked: false }] };
        }
        return { rows: [] };
      });
      return { query: transactionQuery, release: vi.fn() };
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return { rows: [{
          id: "admin-1", email: "admin@example.org", password_hash: passwordHash, status: "active",
          email_verified_at: new Date(), is_super_admin: true, mfa_enabled_at: new Date(),
          secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag,
          locked_until: null
        }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: key },
      authDatabase: { query, connect }
    });

    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: {
        email: "admin@example.org",
        password: "a-long-test-password-123",
        totpCode: currentTotpCode(secret, Date.now())
      }
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe("MFA Required");
    expect(transactionNumber).toBe(2);
    expect(transactionStatements[0]?.some(sql => sql.includes("INSERT INTO public.user_sessions"))).toBe(false);
    expect(transactionStatements[0]?.some(sql => sql.includes("UPDATE public.users SET last_login_at"))).toBe(false);
    await app.close();
  });

  it("requires a second factor when a Super Admin has enrolled MFA", async () => {
    const passwordHash = await hashPassword("a-long-test-password-123");
    const key = Buffer.alloc(32, 9).toString("base64");
    const encrypted = encryptTotpSecret("JBSWY3DPEHPK3PXP", key);
    const transactionStatements: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionStatements.push(sql);
      if (sql.includes("SELECT status, email_verified_at, password_hash")) {
        return { rows: [{ status: "active", email_verified_at: new Date(), password_hash: passwordHash }] };
      }
      if (sql.includes("SELECT EXISTS")) return { rows: [{ is_super_admin: true }] };
      if (sql.includes("FROM public.user_mfa")) {
        return { rows: [{
          enabled_at: new Date(), secret_ciphertext: encrypted.ciphertext,
          secret_nonce: encrypted.nonce, secret_tag: encrypted.tag
        }] };
      }
      return { rows: [] };
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.users u LEFT JOIN public.user_mfa")) {
        return { rows: [{
          id: "admin-1", password_hash: passwordHash, status: "active",
          email_verified_at: new Date(), is_super_admin: true, mfa_enabled_at: new Date(),
          secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag
        }] };
      }
      return { rows: [] };
    });
    const releases = [vi.fn(), vi.fn()];
    let connections = 0;

    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: key },
      authDatabase: {
        query,
        connect: async () => ({
          query: transactionQuery,
          release: releases[connections++]!
        })
      }
    });
    const response = await app.inject({
      method: "POST", url: "/auth/login",
      headers: { origin: "https://church.example.org" },
      payload: { email: "admin@example.org", password: "a-long-test-password-123" }
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe("MFA Required");
    expect(transactionStatements.some(sql => sql.includes("INSERT INTO public.audit_logs"))).toBe(true);
    expect(transactionStatements).toContain("BEGIN");
    expect(transactionStatements).toContain("COMMIT");
    expect(connections).toBe(2);
    expect(releases.every(release => release.mock.calls.length === 1)).toBe(true);
    await app.close();
  });
});


describe("Super Admin MFA administrative recovery", () => {
  const actorSession = "A".repeat(43);
  const actorId = "10000000-0000-4000-8000-000000000001";
  const targetId = "00000000-0000-4000-8000-000000000099";

  it("allows a different recently MFA-verified Super Admin to reset an enrolled target", async () => {
    const statements: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      statements.push(sql);
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: actorId }] };
      if (sql.includes("ORDER BY id FOR UPDATE")) return { rows: [{ id: actorId }, { id: targetId }] };
      if (sql.includes("SELECT id FROM public.users WHERE id = $1 FOR UPDATE")) return { rows: [{ id: actorId }] };
      if (sql.includes("SELECT u.id AS user_id, u.email")) return { rows: [{ user_id: actorId, email: "actor@example.org" }] };
      if (sql.includes("SELECT user_id FROM public.user_mfa")) return { rows: [{ user_id: actorId }] };
      if (sql.includes("SELECT u.id, u.email FROM public.users")) return { rows: [{ id: targetId, email: "target@example.org" }] };
      if (sql.includes("UPDATE public.user_mfa SET enabled_at")) return { rows: [{ user_id: targetId }] };
      if (sql.includes("UPDATE public.user_mfa_recovery_codes")) return { rows: Array.from({ length: 8 }, (_, index) => ({ id: String(index) })) };
      if (sql.includes("UPDATE public.user_sessions")) return { rows: [{ id: "session-1" }, { id: "session-2" }] };
      return { rows: [] };
    });
    const query = vi.fn(async () => ({ rows: [] }));
    const release = vi.fn();
    const app = await buildApp({
      config,
      authDatabase: {
        query,
        connect: async () => ({ query: transactionQuery, release })
      }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/platform/super-admins/" + targetId + "/mfa/reset",
      headers: {
        origin: "https://church.example.org",
        cookie: "gpc_session=" + actorSession
      }
    });

    expect(response.statusCode).toBe(200);
    expect(statements.some(sql => sql.includes("INSERT INTO public.email_outbox"))).toBe(true);
    expect(response.json()).toMatchObject({
      reset: true,
      userId: targetId,
      sessionsRevoked: 2,
      recoveryCodesInvalidated: 8
    });
    expect(statements[0]).toBe("BEGIN");
    expect(statements.some(sql => sql.includes("ORDER BY id FOR UPDATE"))).toBe(true);
    expect(statements.some(sql => sql.includes("INSERT INTO public.audit_logs"))).toBe(true);
    expect(statements).toContain("COMMIT");
    expect(release).toHaveBeenCalledOnce();
    await app.close();
  });

  it("fails closed when the actor is not eligible or the target is not another enrolled Super Admin", async () => {
    const transactionQuery = vi.fn(async (sql: string) => {
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: actorId }] };
      if (sql.includes("ORDER BY id FOR UPDATE")) return { rows: [{ id: actorId }, { id: targetId }] };
      return { rows: [] };
    });
    const app = await buildApp({
      config,
      authDatabase: {
        query: vi.fn(async () => ({ rows: [] })),
        connect: async () => ({ query: transactionQuery, release: vi.fn() })
      }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/platform/super-admins/" + targetId + "/mfa/reset",
      headers: {
        origin: "https://church.example.org",
        cookie: "gpc_session=" + actorSession
      }
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("MFA Reset Unavailable");
    expect(transactionQuery).not.toHaveBeenCalledWith(expect.stringContaining("UPDATE public.user_mfa SET enabled_at"), expect.anything());
    await app.close();
  });

  it("does not attempt a reset without a valid session cookie", async () => {
    const query = vi.fn();
    const connect = vi.fn();
    const app = await buildApp({ config, authDatabase: { query, connect } });
    const response = await app.inject({
      method: "POST",
      url: "/auth/platform/super-admins/" + targetId + "/mfa/reset",
      headers: { origin: "https://church.example.org" }
    });

    expect(response.statusCode).toBe(404);
    expect(query).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("authentication origin protection", () => {
  it("rejects cross-origin authentication POST requests", async () => {
    const app = await buildApp({ config });
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      headers: { origin: "https://attacker.example" },
      payload: { email: "person@example.org", password: "a-long-test-password-123" }
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });
});
