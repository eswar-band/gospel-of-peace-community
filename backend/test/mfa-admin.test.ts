import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { encryptTotpSecret } from "../src/auth/totp.js";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3001,
  logLevel: "silent",
  databaseSsl: false,
  authPublicBaseUrl: "https://church.example.org"
};

function totpCode(secret: string, now = Date.now()): string {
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

const actorCookie = `gpc_session=${"A".repeat(43)}`;
const targetId = "20000000-0000-4000-8000-000000000002";

describe("Super Admin MFA reset administration", () => {
  it("requires a recent MFA-authenticated Super Admin and atomically resets another Super Admin", async () => {
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
      if (sql.includes("SELECT target.email")) return { rows: [{ email: "target@example.org" }] };
      if (sql.includes("WITH actor AS MATERIALIZED")) {
        return { rows: [{
          resource_id: targetId,
          sessions_revoked: "2",
          recovery_codes_invalidated: "8"
        }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: `/auth/platform/super-admins/${targetId}/mfa/reset`,
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      reset: true,
      userId: targetId,
      sessionsRevoked: 2,
      recoveryCodesInvalidated: 8
    });
    expect(query).toHaveBeenCalledTimes(2);
    const [emailSql, emailValues] = query.mock.calls[0]!;
    expect(emailSql).toContain("JOIN public.user_mfa actor_mfa");
    expect(emailSql).toContain("JOIN public.user_mfa target_mfa");
    expect(emailSql).toContain("target.id <> actor.user_id");
    expect(emailSql).toContain("r.role_key = 'super_admin'");
    expect(emailSql).toContain("s.mfa_verified_at > now() - interval '10 minutes'");
    expect(emailValues?.[1]).toBe(targetId);
    const [sql, values] = query.mock.calls[1]!;
    expect(sql).toContain("s.mfa_verified_at > now() - interval '10 minutes'");
    expect(sql).toContain("u.id <> (SELECT user_id FROM actor)");
    expect(sql).toContain("UPDATE public.user_mfa_recovery_codes");
    expect(sql).toContain("UPDATE public.user_sessions");
    expect(sql).toContain("'super_admin.mfa.reset_by_admin'");
    expect(values?.[1]).toBe(targetId);
    await app.close();
  });

  it("does not disclose or reset an ineligible target or an actor without recent MFA", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: `/auth/platform/super-admins/${targetId}/mfa/reset`,
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("MFA Reset Unavailable");
    await app.close();
  });

  it("validates the target identifier before querying the database", async () => {
    const query = vi.fn();
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: "/auth/platform/super-admins/not-a-uuid/mfa/reset",
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
    await app.close();
  });
});


describe("transactional MFA enrollment authorization", () => {
  const adminId = "10000000-0000-4000-8000-000000000001";
  const encryptionKey = Buffer.alloc(32, 5).toString("base64");

  it("revalidates and locks the Super Admin session inside the enrollment transaction", async () => {
    const transactionSql: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionSql.push(sql);
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: adminId }] };
      if (sql.includes("SELECT u.id AS user_id, u.email")) return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      return { rows: [] };
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.user_sessions s JOIN public.users u")) {
        return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      }
      return { rows: [] };
    });
    const release = vi.fn();
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: encryptionKey },
      authDatabase: { query, connect: async () => ({ query: transactionQuery, release }) }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/mfa/totp/enroll",
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(200);
    expect(transactionSql[0]).toBe("BEGIN");
    expect(transactionSql.some(sql => sql.includes("SELECT id FROM public.users") && sql.includes("FOR UPDATE"))).toBe(true);
    expect(transactionSql.some(sql => sql.includes("LIMIT 1 FOR UPDATE OF s"))).toBe(true);
    expect(transactionSql.some(sql => sql.includes("INSERT INTO public.user_mfa"))).toBe(true);
    expect(transactionSql.some(sql => sql.includes("INSERT INTO public.audit_logs"))).toBe(true);
    expect(transactionSql).toContain("COMMIT");
    expect(release).toHaveBeenCalledOnce();
    await app.close();
  });

  it("does not start enrollment when the session is revoked before the transaction revalidation", async () => {
    const transactionSql: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionSql.push(sql);
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: adminId }] };
      if (sql.includes("SELECT u.id AS user_id, u.email")) return { rows: [] };
      return { rows: [] };
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.user_sessions s JOIN public.users u")) {
        return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: encryptionKey },
      authDatabase: { query, connect: async () => ({ query: transactionQuery, release: vi.fn() }) }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/mfa/totp/enroll",
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(403);
    expect(transactionSql.some(sql => sql.includes("INSERT INTO public.user_mfa"))).toBe(false);
    expect(transactionSql).toContain("COMMIT");
    await app.close();
  });

  it("marks the current session MFA-verified atomically when enrollment is confirmed", async () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, encryptionKey);
    const transactionSql: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionSql.push(sql);
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: adminId }] };
      if (sql.includes("SELECT id FROM public.users")) return { rows: [{ id: adminId }] };
      if (sql.includes("SELECT u.id AS user_id, u.email")) return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      if (sql.includes("SELECT secret_ciphertext, secret_nonce, secret_tag, enabled_at FROM public.user_mfa WHERE user_id = $1 FOR UPDATE")) {
        return { rows: [{ secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag, enabled_at: null }] };
      }
      if (sql.includes("WITH enabled AS")) return { rows: Array.from({ length: 10 }, (_, index) => ({ id: String(index) })) };
      if (sql.includes("UPDATE public.user_sessions") && sql.includes("mfa_verified_at = now()")) return { rows: [{ id: "session-1" }] };
      return { rows: [] };
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.user_sessions s JOIN public.users u")) {
        return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      }
      if (sql.includes("SELECT secret_ciphertext, secret_nonce, secret_tag, enabled_at FROM public.user_mfa")) {
        return { rows: [{ secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag, enabled_at: null }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: encryptionKey },
      authDatabase: { query, connect: async () => ({ query: transactionQuery, release: vi.fn() }) }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/mfa/totp/confirm",
      headers: { origin: "https://church.example.org", cookie: actorCookie },
      payload: { code: totpCode(secret) }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().enabled).toBe(true);
    expect(response.json().recoveryCodes).toHaveLength(10);
    expect(transactionSql.some(sql => sql.includes("UPDATE public.user_sessions") && sql.includes("mfa_verified_at = now()"))).toBe(true);
    expect(transactionSql.some(sql => sql.includes("INSERT INTO public.audit_logs"))).toBe(true);
    expect(transactionSql).toContain("COMMIT");
    await app.close();
  });

  it("revalidates the session and confirms the unchanged pending factor within the activation transaction", async () => {
    const secret = "JBSWY3DPEHPK3PXP";
    const encrypted = encryptTotpSecret(secret, encryptionKey);
    const transactionSql: string[] = [];
    const transactionQuery = vi.fn(async (sql: string) => {
      transactionSql.push(sql);
      if (sql.includes("SELECT user_id FROM public.user_sessions")) return { rows: [{ user_id: adminId }] };
      if (sql.includes("SELECT u.id AS user_id, u.email")) return { rows: [] };
      return { rows: [] };
    });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM public.user_sessions s JOIN public.users u")) {
        return { rows: [{ user_id: adminId, email: "admin@example.org" }] };
      }
      if (sql.includes("SELECT secret_ciphertext, secret_nonce, secret_tag, enabled_at FROM public.user_mfa")) {
        return { rows: [{ secret_ciphertext: encrypted.ciphertext, secret_nonce: encrypted.nonce, secret_tag: encrypted.tag, enabled_at: null }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({
      config: { ...config, mfaEncryptionKey: encryptionKey },
      authDatabase: { query, connect: async () => ({ query: transactionQuery, release: vi.fn() }) }
    });
    const response = await app.inject({
      method: "POST",
      url: "/auth/mfa/totp/confirm",
      headers: { origin: "https://church.example.org", cookie: actorCookie },
      payload: { code: totpCode(secret) }
    });

    expect(response.statusCode).toBe(403);
    expect(transactionSql.some(sql => sql.includes("FROM public.user_mfa WHERE user_id = $1 FOR UPDATE"))).toBe(false);
    expect(transactionSql.some(sql => sql.includes("UPDATE public.user_mfa SET enabled_at"))).toBe(false);
    expect(transactionSql).toContain("COMMIT");
    await app.close();
  });
});
