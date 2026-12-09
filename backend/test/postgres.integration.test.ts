import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../src/app.js";
import { createOpaqueToken, hashOpaqueToken, hashPassword } from "../src/auth/auth-service.js";
import { encryptTotpSecret, generateTotpSecret } from "../src/auth/totp.js";
import type { TenantResolutionDatabase } from "../src/tenancy/tenant-resolver.js";
import type { TransactionalDatabase } from "../src/auth/tenant-authorization.js";

const enabled = Boolean(process.env.DATABASE_URL && process.env.DATABASE_ADMIN_URL);
const password = "integration-test-password-2026";
const mfaEncryptionKey = Buffer.alloc(32, 17).toString("base64");
const config: BuildAppOptions["config"] = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3001,
  logLevel: "error",
  databaseSsl: false,
  authPublicBaseUrl: "https://auth.integration.test",
  mfaEncryptionKey
};

function totpCode(secret: string, now = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of secret) bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  const key: number[] = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    key.push(parseInt(bits.slice(index, index + 8), 2));
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac("sha1", Buffer.from(key)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary = ((digest[offset]! & 127) << 24) |
    ((digest[offset + 1]! & 255) << 16) |
    ((digest[offset + 2]! & 255) << 8) |
    (digest[offset + 3]! & 255);
  return String(binary % 1_000_000).padStart(6, "0");
}

describe.skipIf(!enabled)("real PostgreSQL integration and concurrency", () => {
  let adminPool: Pool;
  let runtimePool: Pool;

  beforeAll(async () => {
    adminPool = new Pool({
      connectionString: process.env.DATABASE_ADMIN_URL,
      max: 4,
      application_name: "gpc-pg-it-admin"
    });
    runtimePool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 8,
      application_name: "gpc-pg-it-runtime"
    });
    await adminPool.query("SELECT 1");
    const result = await runtimePool.query<{
      current_user: string;
      session_user: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      "SELECT current_user, session_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user"
    );
    expect(result.rows[0]?.current_user).toBe("gpc_app_runtime");
    expect(result.rows[0]?.session_user).toBe("gpc_test_app");
    expect(result.rows[0]?.rolsuper).toBe(false);
    expect(result.rows[0]?.rolbypassrls).toBe(false);
  }, 20_000);

  afterAll(async () => {
    await runtimePool?.end();
    await adminPool?.end();
  });

  async function createApp() {
    return buildApp({
      config,
      authDatabase: runtimePool as unknown as NonNullable<BuildAppOptions["authDatabase"]>,
      tenantDatabase: runtimePool as unknown as TenantResolutionDatabase,
      authorizationDatabase: runtimePool as unknown as TransactionalDatabase
    });
  }

  async function createUser(input: {
    id: string;
    email: string;
    superAdmin?: boolean;
    passwordHash?: string;
  }): Promise<void> {
    await adminPool.query(
      "INSERT INTO public.users (id, email, email_normalized, password_hash, status, email_verified_at) " +
      "VALUES ($1, $2, $2, $3, 'active', now())",
      [input.id, input.email, input.passwordHash ?? null]
    );
    if (input.superAdmin) {
      await adminPool.query(
        "INSERT INTO public.platform_user_roles (user_id, role_key) VALUES ($1, 'super_admin')",
        [input.id]
      );
    }
  }

  async function createSession(input: {
    userId: string;
    token: string;
    mfaVerified?: boolean;
  }): Promise<void> {
    await adminPool.query(
      "INSERT INTO public.user_sessions " +
      "(id, user_id, token_hash, expires_at, idle_expires_at, mfa_verified_at) " +
      "VALUES ($1, $2, $3, now() + interval '7 days', now() + interval '30 minutes', " +
      "CASE WHEN $4 THEN now() ELSE NULL END)",
      [randomUUID(), input.userId, hashOpaqueToken(input.token), Boolean(input.mfaVerified)]
    );
  }

  async function createMfaFactor(userId: string, secret: string): Promise<void> {
    const encrypted = encryptTotpSecret(secret, mfaEncryptionKey);
    await adminPool.query(
      "INSERT INTO public.user_mfa " +
      "(user_id, secret_ciphertext, secret_nonce, secret_tag, enabled_at) " +
      "VALUES ($1, $2, $3, $4, now())",
      [userId, encrypted.ciphertext, encrypted.nonce, encrypted.tag]
    );
  }

  async function waitForBlockedQuery(fragment: string, description: string): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const result = await adminPool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM pg_stat_activity " +
        "WHERE datname = current_database() " +
        "AND application_name = 'gpc-pg-it-runtime' " +
        "AND wait_event_type = 'Lock' AND query ILIKE $1",
        ["%" + fragment + "%"]
      );
      if (Number(result.rows[0]?.count ?? 0) > 0) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for PostgreSQL lock: " + description);
  }

  async function cleanup(userIds: string[], tenantIds: string[] = []): Promise<void> {
    // The audit immutability trigger is disabled only while removing disposable
    // integration fixtures with the database-owner connection.
    await adminPool.query("ALTER TABLE public.audit_logs DISABLE TRIGGER audit_logs_immutable");
    try {
      await adminPool.query(
        "DELETE FROM public.audit_logs WHERE actor_user_id = ANY($1::uuid[])",
        [userIds]
      );
    } finally {
      await adminPool.query("ALTER TABLE public.audit_logs ENABLE TRIGGER audit_logs_immutable");
    }
    await adminPool.query("DELETE FROM public.user_mfa_recovery_codes WHERE user_id = ANY($1::uuid[])", [userIds]);
    await adminPool.query("DELETE FROM public.user_mfa WHERE user_id = ANY($1::uuid[])", [userIds]);
    await adminPool.query("DELETE FROM public.user_auth_security WHERE user_id = ANY($1::uuid[])", [userIds]);
    await adminPool.query("DELETE FROM public.user_sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
    await adminPool.query("DELETE FROM public.tenant_memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
    if (tenantIds.length) {
      await adminPool.query("DELETE FROM public.tenant_domains WHERE tenant_id = ANY($1::uuid[])", [tenantIds]);
    }
    await adminPool.query("DELETE FROM public.platform_user_roles WHERE user_id = ANY($1::uuid[])", [userIds]);
    await adminPool.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [userIds]);
    if (tenantIds.length) {
      await adminPool.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [tenantIds]);
    }
  }

  it("resolves a real tenant and denies a membership from a different tenant under forced RLS", async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const userB = randomUUID();
    const sessionToken = createOpaqueToken();
    const userIds = [userB];
    const tenantIds = [tenantA, tenantB];

    try {
      await adminPool.query(
        "INSERT INTO public.tenants (id, name, slug, status) VALUES " +
        "($1, 'Integration Tenant A', $2, 'active'), ($3, 'Integration Tenant B', $4, 'active')",
        [tenantA, "it-a-" + tenantA.slice(0, 8), tenantB, "it-b-" + tenantB.slice(0, 8)]
      );
      await adminPool.query(
        "INSERT INTO public.tenant_domains " +
        "(id, tenant_id, hostname, domain_type, verification_status, lifecycle_status, is_primary, verified_at) " +
        "VALUES ($1, $2, $3, 'custom_domain', 'verified', 'active', true, now()), " +
        "($4, $5, $6, 'custom_domain', 'verified', 'active', true, now())",
        [
          randomUUID(), tenantA, "a-" + tenantA.slice(0, 8) + ".integration.test",
          randomUUID(), tenantB, "b-" + tenantB.slice(0, 8) + ".integration.test"
        ]
      );
      await createUser({ id: userB, email: "member-" + userB + "@integration.test" });
      await adminPool.query(
        "INSERT INTO public.tenant_memberships (id, tenant_id, user_id, role_key, status) " +
        "VALUES ($1, $2, $3, 'member', 'active')",
        [randomUUID(), tenantB, userB]
      );
      await createSession({ userId: userB, token: sessionToken });

      const app = await createApp();
      try {
        const allowed = await app.inject({
          method: "GET",
          url: "/tenant/context",
          headers: {
            host: "b-" + tenantB.slice(0, 8) + ".integration.test",
            cookie: "gpc_session=" + sessionToken
          }
        });
        expect(allowed.statusCode).toBe(200);
        expect(allowed.json()).toMatchObject({
          tenant: { id: tenantB },
          user: { id: userB, role: "member" }
        });

        const denied = await app.inject({
          method: "GET",
          url: "/tenant/context",
          headers: {
            host: "a-" + tenantA.slice(0, 8) + ".integration.test",
            cookie: "gpc_session=" + sessionToken
          }
        });
        expect(denied.statusCode).toBe(403);
        expect(denied.json().error).toBe("Forbidden");
      } finally {
        await app.close();
      }
    } finally {
      await cleanup(userIds, tenantIds);
    }
  }, 30_000);

  async function runMfaResetRace(resetLocksFirst: boolean): Promise<void> {
    const actorId = randomUUID();
    const targetId = randomUUID();
    const userIds = [actorId, targetId];
    const actorToken = createOpaqueToken();
    const targetSecret = generateTotpSecret();
    const actorSecret = generateTotpSecret();
    const targetPasswordHash = await hashPassword(password);
    const blocker = await adminPool.connect();
    let app: Awaited<ReturnType<typeof createApp>> | undefined;

    try {
      await createUser({
        id: actorId,
        email: "actor-" + actorId + "@integration.test",
        superAdmin: true
      });
      await createUser({
        id: targetId,
        email: "target-" + targetId + "@integration.test",
        superAdmin: true,
        passwordHash: targetPasswordHash
      });
      await createMfaFactor(actorId, actorSecret);
      await createMfaFactor(targetId, targetSecret);
      await createSession({ userId: actorId, token: actorToken, mfaVerified: true });

      const actorVisibility = await runtimePool.query<{ user_id: string }>(
        "SELECT u.id AS user_id FROM public.user_sessions s " +
        "JOIN public.users u ON u.id = s.user_id " +
        "JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin' " +
        "JOIN public.user_mfa m ON m.user_id = u.id AND m.enabled_at IS NOT NULL " +
        "WHERE s.token_hash = $1 AND s.revoked_at IS NULL " +
        "AND s.expires_at > now() AND s.idle_expires_at > now() " +
        "AND s.mfa_verified_at > now() - interval '10 minutes'",
        [hashOpaqueToken(actorToken)]
      );
      expect(actorVisibility.rows[0]?.user_id).toBe(actorId);
      const policyState = await runtimePool.query(
        "SELECT policyname, permissive, roles, cmd, with_check " +
        "FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_logs' ORDER BY policyname"
      );
      const policyEvaluation = await runtimePool.query(
        "SELECT NULL::uuid IS NULL AS tenant_ok, $1::uuid IS NOT NULL AS actor_ok, " +
        "EXISTS (SELECT 1 FROM public.platform_user_roles r " +
        "WHERE r.user_id = $1 AND r.role_key = 'super_admin') AS role_ok",
        [actorId]
      );
      let directAudit;
      try {
        directAudit = await runtimePool.query<{ id: string }>(
          "INSERT INTO public.audit_logs " +
          "(id, tenant_id, actor_user_id, action, resource_type, outcome) " +
          "VALUES ($1, NULL, $2, 'integration.test.policy_check', 'platform_security', 'success') " +
          "RETURNING id",
          [randomUUID(), actorId]
        );
      } catch (error) {
        throw new Error(
          "Platform audit policy diagnostic: " +
          JSON.stringify({ policies: policyState.rows, evaluation: policyEvaluation.rows, error: String(error) })
        );
      }
      expect(directAudit.rows).toHaveLength(1);

      app = await createApp();
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM public.users WHERE id = $1 FOR UPDATE", [targetId]);

      let loginResponse: Awaited<ReturnType<FastifyInstance["inject"]>>;
      let resetResponse: Awaited<ReturnType<FastifyInstance["inject"]>>;

      if (resetLocksFirst) {
        const resetRequest = app.inject({
          method: "POST",
          url: "/auth/platform/super-admins/" + targetId + "/mfa/reset",
          headers: {
            origin: "https://auth.integration.test",
            cookie: "gpc_session=" + actorToken
          }
        });
        await waitForBlockedQuery("WITH actor AS MATERIALIZED", "MFA reset waiting for target user lock");

        const loginRequest = app.inject({
          method: "POST",
          url: "/auth/login",
          headers: { origin: "https://auth.integration.test" },
          payload: {
            email: "target-" + targetId + "@integration.test",
            password,
            totpCode: totpCode(targetSecret)
          }
        });
        await waitForBlockedQuery("SELECT status, email_verified_at, password_hash", "login waiting behind MFA reset");
        await blocker.query("COMMIT");
        [resetResponse, loginResponse] = await Promise.all([resetRequest, loginRequest]);
      } else {
        // Queue login first behind the test-held row lock, then queue reset.
        const loginRequest = app.inject({
          method: "POST",
          url: "/auth/login",
          headers: { origin: "https://auth.integration.test" },
          payload: {
            email: "target-" + targetId + "@integration.test",
            password,
            totpCode: totpCode(targetSecret)
          }
        });
        await waitForBlockedQuery("SELECT status, email_verified_at, password_hash", "login waiting for target user lock");

        const resetRequest = app.inject({
          method: "POST",
          url: "/auth/platform/super-admins/" + targetId + "/mfa/reset",
          headers: {
            origin: "https://auth.integration.test",
            cookie: "gpc_session=" + actorToken
          }
        });
        await waitForBlockedQuery("WITH actor AS MATERIALIZED", "MFA reset waiting behind login");
        await blocker.query("COMMIT");
        [loginResponse, resetResponse] = await Promise.all([loginRequest, resetRequest]);
      }

      expect(resetResponse.statusCode).toBe(200);
      if (resetLocksFirst) {
        expect(loginResponse.statusCode).toBe(401);
        expect(loginResponse.json().error).toBe("MFA Required");
      } else {
        expect(loginResponse.statusCode).toBe(200);
      }

      const activeSessions = await adminPool.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.user_sessions " +
        "WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()",
        [targetId]
      );
      expect(Number(activeSessions.rows[0]?.count)).toBe(0);
    } finally {
      try {
        await blocker.query("ROLLBACK");
      } catch {
        // The transaction may already have committed.
      }
      blocker.release();
      await app?.close();
      await cleanup(userIds);
    }
  }

  it("serializes an MFA reset before a concurrent login and rejects the stale factor", async () => {
    await runMfaResetRace(true);
  }, 45_000);

  it("allows a login already holding the user lock to finish, then reset revokes its session", async () => {
    await runMfaResetRace(false);
  }, 45_000);
});
