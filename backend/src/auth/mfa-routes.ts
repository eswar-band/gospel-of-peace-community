import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withAuthTransaction, type AuthDatabase, type AuthTransactionClient } from "./auth-service.js";
import { encryptSecurityEmailPayload } from "./email-outbox.js";
import { createId } from "./auth-service.js";
import { writePlatformAuditEvent } from "./audit.js";
import { parseSessionCookie, hashOpaqueToken } from "./auth-service.js";
import { createRecoveryCodes, decryptTotpSecret, encryptTotpSecret, hashRecoveryCode, newRecoveryCodeId, generateTotpSecret, matchingTotpCounter, totpProvisioningUri } from "./totp.js";

const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();

export interface MfaRouteOptions {
  database?: AuthDatabase;
  encryptionKey?: string;
  emailOutboxEncryptionKey?: string;
}

async function requireSuperAdminInTransaction(client: AuthTransactionClient, token: string): Promise<{ userId: string; email: string } | null> {
  // Resolve the owner first, then lock user -> session. This matches the lock order
  // used by MFA reset and login, avoiding a session/user lock-order inversion.
  const owner = await client.query<{ user_id: string }>(
    "SELECT user_id FROM public.user_sessions WHERE token_hash = $1 LIMIT 1",
    [hashOpaqueToken(token)]
  );
  const userId = owner.rows[0]?.user_id;
  if (!userId) return null;
  await client.query("SELECT id FROM public.users WHERE id = $1 FOR UPDATE", [userId]);
  const result = await client.query<{ user_id: string; email: string }>(
    "SELECT u.id AS user_id, u.email " +
    "FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id " +
    "JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin' " +
    "WHERE s.token_hash = $1 AND s.user_id = $2 AND s.revoked_at IS NULL " +
    "AND s.expires_at > now() AND s.idle_expires_at > now() " +
    "AND u.status = 'active' AND u.email_verified_at IS NOT NULL " +
    "AND (NOT EXISTS (SELECT 1 FROM public.user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) " +
    "OR s.mfa_verified_at > now() - interval '10 minutes') " +
    "LIMIT 1 FOR UPDATE OF s",
    [hashOpaqueToken(token), userId]
  );
  const user = result.rows[0];
  return user ? { userId: user.user_id, email: user.email } : null;
}

async function requireSuperAdmin(database: AuthDatabase, cookie: string | undefined): Promise<{ userId: string; email: string } | null> {
  const token = parseSessionCookie(cookie);
  if (!token) return null;
  const result = await database.query<{ user_id: string; email: string }>(
    `SELECT u.id AS user_id, u.email
       FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id
      JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin'
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.idle_expires_at > now() AND u.status = 'active' AND u.email_verified_at IS NOT NULL
        AND (NOT EXISTS (SELECT 1 FROM public.user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL)
             OR s.mfa_verified_at > now() - interval '10 minutes')
      LIMIT 1`, [hashOpaqueToken(token)]);
  const user = result.rows[0];
  return user ? { userId: user.user_id, email: user.email } : null;
}

export async function registerMfaRoutes(app: FastifyInstance, options: MfaRouteOptions): Promise<void> {
  app.post("/auth/mfa/totp/enroll", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!options.database || !options.encryptionKey) return reply.code(503).send({ error: "MFA Unavailable", message: "MFA encryption is not configured." });
    const token = parseSessionCookie(request.headers.cookie);
    const admin = await requireSuperAdmin(options.database, request.headers.cookie);
    if (!admin || !token) return reply.code(403).send({ error: "Forbidden", message: "An authenticated Super Admin session is required." });
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret, options.encryptionKey);
    const enrollmentStarted = await withAuthTransaction(options.database, async client => {
      const currentAdmin = await requireSuperAdminInTransaction(client, token);
      if (!currentAdmin || currentAdmin.userId !== admin.userId) return false;
      await client.query(
        `WITH invalidated_codes AS (
           UPDATE public.user_mfa_recovery_codes SET used_at = now()
            WHERE user_id = $1 AND used_at IS NULL
         )
         INSERT INTO public.user_mfa (user_id, secret_ciphertext, secret_nonce, secret_tag, enabled_at)
         VALUES ($1,$2,$3,$4,NULL)
         ON CONFLICT (user_id) DO UPDATE SET secret_ciphertext = EXCLUDED.secret_ciphertext,
           secret_nonce = EXCLUDED.secret_nonce, secret_tag = EXCLUDED.secret_tag,
           enabled_at = NULL, last_totp_counter = NULL, updated_at = now()`,
        [admin.userId, encrypted.ciphertext, encrypted.nonce, encrypted.tag]);
      await writePlatformAuditEvent(client, admin.userId, "super_admin.mfa.enrollment_started", "success");
      return true;
    });
    if (!enrollmentStarted) return reply.code(403).send({ error: "Forbidden", message: "An authenticated Super Admin session is required." });
    return reply.send({
      secret,
      provisioningUri: totpProvisioningUri(secret, admin.email),
      message: "Add this account to an authenticator app, then confirm with the current six-digit code. This secret is shown only during enrollment."
    });
  });

  app.post("/auth/mfa/totp/confirm", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = codeSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "Invalid Request", message: "Enter a valid six-digit authenticator code." });
    if (!options.database || !options.encryptionKey) return reply.code(503).send({ error: "MFA Unavailable", message: "MFA encryption is not configured." });
    const token = parseSessionCookie(request.headers.cookie);
    const admin = await requireSuperAdmin(options.database, request.headers.cookie);
    if (!admin || !token) return reply.code(403).send({ error: "Forbidden", message: "An authenticated Super Admin session is required." });
    const stored = await options.database.query<{ secret_ciphertext: Buffer; secret_nonce: Buffer; secret_tag: Buffer; enabled_at: Date | null }>(
      "SELECT secret_ciphertext, secret_nonce, secret_tag, enabled_at FROM public.user_mfa WHERE user_id = $1 LIMIT 1", [admin.userId]);
    const row = stored.rows[0];
    if (!row || row.enabled_at) return reply.code(409).send({ error: "MFA Enrollment Conflict", message: "Start a new enrollment before confirming." });
    let secret: string;
    try { secret = decryptTotpSecret(row.secret_ciphertext, row.secret_nonce, row.secret_tag, options.encryptionKey); }
    catch { return reply.code(503).send({ error: "MFA Unavailable", message: "The stored MFA secret could not be opened." }); }
    const matchedCounter = matchingTotpCounter(secret, body.data.code);
    if (matchedCounter === null) return reply.code(400).send({ error: "Invalid Code", message: "The authenticator code is invalid or expired." });
    const recoveryCodes = createRecoveryCodes();
    const activation = await withAuthTransaction(options.database, async client => {
      const currentAdmin = await requireSuperAdminInTransaction(client, token);
      if (!currentAdmin || currentAdmin.userId !== admin.userId) return null;
      const currentFactor = await client.query<{ secret_ciphertext: Buffer; secret_nonce: Buffer; secret_tag: Buffer; enabled_at: Date | null }>(
        "SELECT secret_ciphertext, secret_nonce, secret_tag, enabled_at FROM public.user_mfa WHERE user_id = $1 FOR UPDATE",
        [admin.userId]
      );
      const currentRow = currentFactor.rows[0];
      if (!currentRow || currentRow.enabled_at ||
          !currentRow.secret_ciphertext.equals(row.secret_ciphertext) ||
          !currentRow.secret_nonce.equals(row.secret_nonce) ||
          !currentRow.secret_tag.equals(row.secret_tag)) return false;
      const result = await client.query<{ id: string }>(
        `WITH enabled AS (
           UPDATE public.user_mfa SET enabled_at = now(), last_totp_counter = $2, updated_at = now()
            WHERE user_id = $1 AND enabled_at IS NULL RETURNING user_id
         )
         INSERT INTO public.user_mfa_recovery_codes (id, user_id, code_hash)
         SELECT value.id, enabled.user_id, value.code_hash
           FROM enabled CROSS JOIN unnest($3::uuid[], $4::bytea[]) AS value(id, code_hash)
         RETURNING id`,
        [admin.userId, matchedCounter, recoveryCodes.map(() => newRecoveryCodeId()), recoveryCodes.map(hashRecoveryCode)]);
      if (result.rows.length !== recoveryCodes.length) {
        // A partial recovery-code set must never commit with an enabled factor.
        throw new Error("MFA recovery-code creation was incomplete");
      }
      const verifiedSession = await client.query<{ id: string }>(
        `UPDATE public.user_sessions
            SET mfa_verified_at = now()
          WHERE token_hash = $1 AND user_id = $2 AND revoked_at IS NULL
          RETURNING id`,
        [hashOpaqueToken(token), admin.userId]
      );
      if (!verifiedSession.rows[0]) {
        // Force rollback of factor activation and recovery-code inserts if the
        // authenticated session is no longer present.
        throw new Error("MFA confirmation session is no longer active");
      }
      await writePlatformAuditEvent(client, admin.userId, "super_admin.mfa.enabled", "success", { recoveryCodesIssued: recoveryCodes.length });
      return true;
    });
    if (activation === null) return reply.code(403).send({ error: "Forbidden", message: "An authenticated Super Admin session is required." });
    if (!activation) {
      return reply.code(409).send({ error: "MFA Enrollment Conflict", message: "MFA enrollment changed before confirmation completed." });
    }
    return reply.send({
      enabled: true,
      recoveryCodes,
      warning: "Save these recovery codes securely. They are displayed once and cannot be retrieved again."
    });
  });

  app.post("/auth/platform/super-admins/:userId/mfa/reset", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (request, reply) => {
    if (!options.database) return reply.code(503).send({ error: "MFA Unavailable", message: "MFA administration is not configured." });
    const params = z.object({ userId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid Super Admin user ID." });
    const actorToken = parseSessionCookie(request.headers.cookie);
    if (!actorToken) return reply.code(404).send({ error: "MFA Reset Unavailable", message: "The account is not eligible for this reset." });

    // Prepare the encrypted notice before the atomic reset statement so the
    // reset, audit event and durable notification enqueue commit together.
    const targetEmailResult = await options.database.query<{ email: string }>(
      `WITH actor AS MATERIALIZED (
         SELECT u.id AS user_id
           FROM public.user_sessions s
           JOIN public.users u ON u.id = s.user_id
           JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin'
           JOIN public.user_mfa actor_mfa ON actor_mfa.user_id = u.id AND actor_mfa.enabled_at IS NOT NULL
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL
            AND s.expires_at > now() AND s.idle_expires_at > now()
            AND s.mfa_verified_at > now() - interval '10 minutes'
            AND u.status = 'active' AND u.email_verified_at IS NOT NULL
          LIMIT 1
       ),
       target AS MATERIALIZED (
         SELECT u.id, u.email
           FROM public.users u
           JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin'
           JOIN public.user_mfa target_mfa ON target_mfa.user_id = u.id AND target_mfa.enabled_at IS NOT NULL
          WHERE u.id = $2 AND u.status = 'active'
       )
       SELECT target.email
         FROM actor CROSS JOIN target
        WHERE target.id <> actor.user_id
        LIMIT 1`,
      [hashOpaqueToken(actorToken), params.data.userId]
    );
    const targetEmail = targetEmailResult.rows[0]?.email;
    const resetAt = new Date().toISOString();
    const encryptedNotice = targetEmail && options.emailOutboxEncryptionKey
      ? encryptSecurityEmailPayload({ type: "mfa_reset", email: targetEmail, resetAt }, options.emailOutboxEncryptionKey)
      : null;
    const notificationId = createId();
    const dedupeKey = `mfa-reset:${params.data.userId}:${notificationId}`;

    // A single statement verifies recent MFA for the actor, locks an eligible
    // different Super Admin, resets the target factor, consumes recovery codes,
    // revokes sessions, writes the audit event and enqueues its encrypted alert.
    const result = await options.database.query<{ resource_id: string; sessions_revoked: string; recovery_codes_invalidated: string }>(
      `WITH actor AS MATERIALIZED (
         SELECT u.id AS user_id
           FROM public.user_sessions s
           JOIN public.users u ON u.id = s.user_id
           JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin'
           JOIN public.user_mfa actor_mfa ON actor_mfa.user_id = u.id AND actor_mfa.enabled_at IS NOT NULL
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL
            AND s.expires_at > now() AND s.idle_expires_at > now()
            AND s.mfa_verified_at > now() - interval '10 minutes'
            AND u.status = 'active' AND u.email_verified_at IS NOT NULL
          LIMIT 1
       ),
       target AS MATERIALIZED (
         SELECT u.id
           FROM public.users u
           JOIN public.platform_user_roles r ON r.user_id = u.id AND r.role_key = 'super_admin'
           JOIN public.user_mfa target_mfa ON target_mfa.user_id = u.id AND target_mfa.enabled_at IS NOT NULL
          WHERE u.id = $2 AND u.id <> (SELECT user_id FROM actor)
            AND u.status = 'active'
          FOR UPDATE OF u
       ),
       reset_factor AS (
         UPDATE public.user_mfa m
            SET enabled_at = NULL, last_totp_counter = NULL, updated_at = now()
           FROM target t WHERE m.user_id = t.id
         RETURNING m.user_id
       ),
       invalidate_codes AS (
         UPDATE public.user_mfa_recovery_codes c
            SET used_at = now()
           FROM target t WHERE c.user_id = t.id AND c.used_at IS NULL
         RETURNING c.id
       ),
       revoke_sessions AS (
         UPDATE public.user_sessions s
            SET revoked_at = now()
           FROM target t WHERE s.user_id = t.id AND s.revoked_at IS NULL
         RETURNING s.id
       ),
       -- Platform audit rows are intentionally hidden by tenant-scoped SELECT RLS.
       -- Do not RETURNING from this INSERT; the statement remains atomic, while
       -- the response below is derived from the reset CTEs instead.
       audit_event AS (
         INSERT INTO public.audit_logs
           (id, tenant_id, actor_user_id, action, resource_type, resource_id, outcome, metadata)
         SELECT $3, NULL, actor.user_id, 'super_admin.mfa.reset_by_admin',
                'platform_security', target.id::text, 'success',
                jsonb_build_object(
                  'sessionsRevoked', (SELECT count(*) FROM revoke_sessions),
                  'recoveryCodesInvalidated', (SELECT count(*) FROM invalidate_codes)
                )
           FROM actor CROSS JOIN target
          WHERE (SELECT count(*) FROM reset_factor) = 1
       ),
       queued_notice AS (
         INSERT INTO public.email_outbox
           (id, message_type, dedupe_key, payload_ciphertext, payload_nonce, payload_tag)
         SELECT $4, 'mfa_reset', $5, $6, $7, $8
           FROM actor CROSS JOIN target
          WHERE $9::boolean AND (SELECT count(*) FROM reset_factor) = 1
         ON CONFLICT (dedupe_key) DO NOTHING
       )
       SELECT target.id::text AS resource_id,
              (SELECT count(*)::text FROM revoke_sessions) AS sessions_revoked,
              (SELECT count(*)::text FROM invalidate_codes) AS recovery_codes_invalidated
         FROM actor CROSS JOIN target
        WHERE (SELECT count(*) FROM reset_factor) = 1`,
      [
        hashOpaqueToken(actorToken), params.data.userId, createId(), notificationId, dedupeKey,
        encryptedNotice?.ciphertext ?? null, encryptedNotice?.nonce ?? null,
        encryptedNotice?.tag ?? null, Boolean(encryptedNotice)
      ]
    );
    const reset = result.rows[0];
    if (!reset) return reply.code(404).send({ error: "MFA Reset Unavailable", message: "The account is not eligible for this reset." });
    return reply.send({
      reset: true,
      userId: reset.resource_id,
      sessionsRevoked: Number(reset.sessions_revoked),
      recoveryCodesInvalidated: Number(reset.recovery_codes_invalidated),
      message: "MFA was reset. The account must sign in again and enroll a new authenticator before platform access is restored."
    });
  });

  app.get("/auth/mfa/status", async (request, reply) => {
    if (!options.database) return reply.code(503).send({ error: "MFA Unavailable", message: "MFA is not configured." });
    const admin = await requireSuperAdmin(options.database, request.headers.cookie);
    if (!admin) return reply.code(403).send({ error: "Forbidden", message: "An authenticated Super Admin session is required." });
    const result = await options.database.query<{ enabled_at: Date | null; remaining: string }>(
      `SELECT m.enabled_at,
         (SELECT count(*)::text FROM public.user_mfa_recovery_codes c WHERE c.user_id = m.user_id AND c.used_at IS NULL) AS remaining
       FROM public.user_mfa m WHERE m.user_id = $1 LIMIT 1`, [admin.userId]);
    const row = result.rows[0];
    return reply.send({ enabled: Boolean(row?.enabled_at), remainingRecoveryCodes: Number(row?.remaining ?? 0) });
  });
}
