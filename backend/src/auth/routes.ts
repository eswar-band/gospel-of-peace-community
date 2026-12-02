import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  createId, createOpaqueToken, EMAIL_VERIFICATION_TTL_MS, hashOpaqueToken,
  hashPassword, normalizeEmail, PASSWORD_RESET_TTL_MS, parseSessionCookie,
  SESSION_TTL_SECONDS, sessionCookie, clearSessionCookie, verifyPassword,
  DUMMY_PASSWORD_HASH, withAuthTransaction, type AuthDatabase, type EmailDelivery
} from "./auth-service.js";
import { decryptTotpSecret, hashRecoveryCode, matchingTotpCounter } from "./totp.js";
import { writePlatformAuditEvent } from "./audit.js";
import { enqueueSecurityEmail } from "./email-outbox.js";

const registerSchema = z.object({ email: z.string().email().max(320), password: z.string().min(12).max(128) }).strict();
const emailSchema = z.object({ email: z.string().email().max(320) }).strict();
const tokenSchema = z.object({ token: z.string().min(40).max(64) }).strict();
const resetSchema = z.object({ token: z.string().min(40).max(64), password: z.string().min(12).max(128) }).strict();
const loginSchema = z.object({ email: z.string().email().max(320), password: z.string().min(1).max(128), totpCode: z.string().regex(/^\d{6}$/).optional(), recoveryCode: z.string().min(8).max(32).optional() }).strict().refine(value => !(value.totpCode && value.recoveryCode));

export interface AuthRouteOptions {
  database?: AuthDatabase;
  emailDelivery?: EmailDelivery;
  secureCookies: boolean;
  publicBaseUrl?: string;
  mfaEncryptionKey?: string;
  emailOutboxEncryptionKey?: string;
}
function parseBody<T>(schema: z.ZodType<T>, body: unknown): T | null {
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}
function unavailable(reply: FastifyReply): FastifyReply {
  return reply.code(503).send({ error: "Authentication Unavailable", message: "Authentication is not configured." });
}
function trustedOrigin(origin: string | undefined, publicBaseUrl: string | undefined, tenantHostname?: string): boolean {
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    if (publicBaseUrl && parsedOrigin.origin === new URL(publicBaseUrl).origin) return true;
    // A verified tenant hostname is resolved from the Host header before this
    // hook. Allow its own HTTPS origin for custom-domain tenant sites.
    return Boolean(tenantHostname && parsedOrigin.protocol === "https:" &&
      parsedOrigin.hostname.toLowerCase() === tenantHostname.toLowerCase());
  } catch { return false; }
}
async function createActionToken(database: AuthDatabase, userId: string,
  purpose: "email_verification" | "password_reset", ttlMs: number): Promise<string> {
  const token = createOpaqueToken();
  await database.query(
    `INSERT INTO public.auth_action_tokens (id, user_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 millisecond'))`,
    [createId(), userId, purpose, hashOpaqueToken(token), ttlMs]
  );
  return token;
}

export async function registerAuthRoutes(app: FastifyInstance, options: AuthRouteOptions): Promise<void> {
  // Reject cross-origin browser POSTs before any cookie/session-sensitive auth action.
  app.addHook("preHandler", async (request, reply) => {
    if (request.method === "POST" && request.url.startsWith("/auth/") &&
        !trustedOrigin(request.headers.origin, options.publicBaseUrl, request.tenant?.hostname)) {
      return reply.code(403).send({ error: "Forbidden", message: "A trusted browser origin is required." });
    }
  });
  app.post("/auth/register", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(registerSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email and a password of at least 12 characters." });
    if (!options.database || !options.emailDelivery || !options.publicBaseUrl) return unavailable(reply);
    const email = normalizeEmail(body.email);
    const existing = await options.database.query<{ id: string }>("SELECT id FROM public.users WHERE email_normalized = $1 LIMIT 1", [email]);
    if (existing.rows.length) return reply.code(202).send({ message: "If the address can be registered, verification instructions will be sent." });
    const userId = createId();
    const passwordHash = await hashPassword(body.password);
    try {
      await options.database.query(
        `INSERT INTO public.users (id, email, email_normalized, password_hash, status)
         VALUES ($1, $2, $3, $4, 'pending_verification')`, [userId, email, email, passwordHash]);
      const token = await createActionToken(options.database, userId, "email_verification", EMAIL_VERIFICATION_TTL_MS);
      const verificationUrl = new URL("/verify-email", options.publicBaseUrl);
      verificationUrl.searchParams.set("token", token);
      await options.emailDelivery.sendVerificationEmail({ email, verificationUrl: verificationUrl.toString() });
    } catch (error) {
      request.log.error({ err: error }, "Registration or verification delivery failed");
      return reply.code(503).send({ error: "Registration Unavailable", message: "Registration could not be completed. Please try again later." });
    }
    return reply.code(202).send({ message: "If the address can be registered, verification instructions will be sent." });
  });

  app.post("/auth/verify-email", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(tokenSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "A valid verification token is required." });
    if (!options.database) return unavailable(reply);
    const result = await options.database.query<{ user_id: string }>(
      `WITH consumed AS (
         UPDATE public.auth_action_tokens SET consumed_at = now()
          WHERE token_hash = $1 AND purpose = 'email_verification'
            AND consumed_at IS NULL AND expires_at > now()
          RETURNING user_id
       )
       UPDATE public.users AS u
          SET email_verified_at = COALESCE(u.email_verified_at, now()),
              status = CASE WHEN u.status = 'pending_verification' THEN 'active' ELSE u.status END,
              updated_at = now()
         FROM consumed c WHERE u.id = c.user_id
       RETURNING u.id AS user_id`, [hashOpaqueToken(body.token)]);
    if (!result.rows[0]) return reply.code(400).send({ error: "Invalid Token", message: "The verification link is invalid or expired." });
    return reply.send({ message: "Email address verified. You can now sign in." });
  });

  app.post("/auth/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(loginSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email and password." });
    if (!options.database) return unavailable(reply);
    const email = normalizeEmail(body.email);
    const result = await options.database.query<{
      id: string; email: string; password_hash: string | null; status: string; email_verified_at: Date | string | null;
      is_super_admin: boolean; mfa_enabled_at: Date | null; secret_ciphertext: Buffer | null;
      secret_nonce: Buffer | null; secret_tag: Buffer | null; locked_until: Date | string | null;
    }>(
      `SELECT u.id, u.email, u.password_hash, u.status, u.email_verified_at,
         EXISTS (SELECT 1 FROM public.platform_user_roles r WHERE r.user_id = u.id AND r.role_key = 'super_admin') AS is_super_admin,
         m.enabled_at AS mfa_enabled_at, m.secret_ciphertext, m.secret_nonce, m.secret_tag,
         sec.locked_until
       FROM public.users u LEFT JOIN public.user_mfa m ON m.user_id = u.id
       LEFT JOIN public.user_auth_security sec ON sec.user_id = u.id
       WHERE u.email_normalized = $1 LIMIT 1`, [email]);
    const user = result.rows[0];
    const passwordHashToCheck = user?.password_hash ?? await DUMMY_PASSWORD_HASH;
    const passwordValid = await verifyPassword(passwordHashToCheck, body.password);
    const currentlyLocked = Boolean(user?.locked_until && new Date(user.locked_until).getTime() > Date.now());
    const recordFailedAttempt = async (): Promise<void> => {
      if (!user) return;
      const locked = await options.database!.query<{ locked_until: Date; newly_locked: boolean }>(
        `INSERT INTO public.user_auth_security
           (user_id, failed_attempts, window_started_at, last_failure_at, locked_until, lockout_alerted_at)
         VALUES ($1, 1, now(), now(), NULL, NULL)
         ON CONFLICT (user_id) DO UPDATE SET
           failed_attempts = CASE
             WHEN public.user_auth_security.window_started_at < now() - interval '15 minutes' THEN 1
             ELSE public.user_auth_security.failed_attempts + 1 END,
           window_started_at = CASE
             WHEN public.user_auth_security.window_started_at < now() - interval '15 minutes' THEN now()
             ELSE public.user_auth_security.window_started_at END,
           last_failure_at = now(),
           locked_until = CASE
             WHEN public.user_auth_security.locked_until > now() THEN public.user_auth_security.locked_until
             WHEN (CASE WHEN public.user_auth_security.window_started_at < now() - interval '15 minutes'
                        THEN 1 ELSE public.user_auth_security.failed_attempts + 1 END) >= 5
               THEN now() + interval '15 minutes'
             ELSE NULL END,
           lockout_alerted_at = CASE
             WHEN public.user_auth_security.locked_until IS NULL
               OR public.user_auth_security.locked_until <= now()
             THEN CASE
               WHEN (CASE WHEN public.user_auth_security.window_started_at < now() - interval '15 minutes'
                          THEN 1 ELSE public.user_auth_security.failed_attempts + 1 END) >= 5
               THEN now() ELSE NULL END
             ELSE public.user_auth_security.lockout_alerted_at END,
           updated_at = now()
         RETURNING locked_until, (lockout_alerted_at = updated_at) AS newly_locked`,
        [user.id]);
      const lock = locked.rows[0];
      if (lock?.newly_locked) {
        if (user.is_super_admin) {
          await writePlatformAuditEvent(options.database!, user.id, "auth.account_temporarily_locked", "denied");
        } else {
          request.log.warn({ userId: user.id }, "Account sign-in temporarily locked after repeated failures");
        }
        if (options.emailOutboxEncryptionKey) {
          try {
            const lockedUntil = new Date(lock.locked_until).toISOString();
            await enqueueSecurityEmail(options.database!, options.emailOutboxEncryptionKey, {
              type: "login_lockout", email: user.email, lockedUntil
            }, `login-lockout:${user.id}:${lockedUntil}`);
          } catch (error) {
            request.log.error({ err: error }, "Could not queue login security alert");
          }
        }
      }
    };
    if (!user || !passwordValid || user.status !== "active" || !user.email_verified_at || currentlyLocked) {
      if (user && !currentlyLocked && (!passwordValid || user.status !== "active" || !user.email_verified_at)) await recordFailedAttempt();
      return reply.code(401).send({ error: "Invalid Credentials", message: "Email or password is incorrect, or the account is not verified." });
    }
    if (user.is_super_admin && user.mfa_enabled_at) {
      if (!options.mfaEncryptionKey || !user.secret_ciphertext || !user.secret_nonce || !user.secret_tag) {
        return reply.code(503).send({ error: "MFA Unavailable", message: "Super Admin MFA cannot be verified right now." });
      }
      let validMfa = false;
      if (body.totpCode) {
        try {
          const secret = decryptTotpSecret(user.secret_ciphertext, user.secret_nonce, user.secret_tag, options.mfaEncryptionKey);
          const counter = matchingTotpCounter(secret, body.totpCode);
          if (counter !== null) {
            // Keep replay prevention and its audit record in one transaction:
            // an audit failure rolls back consumption of this authenticator step.
            validMfa = await withAuthTransaction(options.database, async client => {
              const accepted = await client.query<{ user_id: string }>(
                `UPDATE public.user_mfa SET last_totp_counter = $2, updated_at = now()
                  WHERE user_id = $1
                    AND (last_totp_counter IS NULL OR last_totp_counter < $2)
                  RETURNING user_id`,
                [user.id, counter]);
              if (!accepted.rows[0]) return false;
              await writePlatformAuditEvent(client, user.id, "super_admin.mfa.login_verified", "success", { recoveryCodeUsed: false });
              return true;
            });
          }
        } catch (error) {
          // Cryptographic input errors mean an invalid code; database/audit
          // errors must propagate so we never report a successful login.
          if (!(error instanceof Error) || !/MFA|authenticator/i.test(error.message)) throw error;
          validMfa = false;
        }
      } else if (body.recoveryCode) {
        validMfa = await withAuthTransaction(options.database, async client => {
          const consumed = await client.query<{ id: string }>(
            `UPDATE public.user_mfa_recovery_codes SET used_at = now()
              WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
            [user.id, hashRecoveryCode(body.recoveryCode!)]);
          if (!consumed.rows[0]) return false;
          await writePlatformAuditEvent(client, user.id, "super_admin.mfa.login_verified", "success", { recoveryCodeUsed: true });
          return true;
        });
      }
      if (!validMfa) {
        await recordFailedAttempt();
        await writePlatformAuditEvent(options.database, user.id, "super_admin.mfa.login_denied", "denied");
        return reply.code(401).send({ error: "MFA Required", message: "A valid authenticator or unused recovery code is required." });
      }
    }
    await options.database.query(
      `INSERT INTO public.user_auth_security (user_id, failed_attempts, updated_at)
       VALUES ($1, 0, now())
       ON CONFLICT (user_id) DO UPDATE SET
         failed_attempts = 0, window_started_at = NULL, locked_until = NULL,
         last_failure_at = NULL, updated_at = now()`,
      [user.id]);
    const previousToken = parseSessionCookie(request.headers.cookie);
    if (previousToken) await options.database.query("UPDATE public.user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [hashOpaqueToken(previousToken)]);
    const token = createOpaqueToken();
    await options.database.query(
      `INSERT INTO public.user_sessions (id, user_id, token_hash, expires_at, mfa_verified_at)
       VALUES ($1, $2, $3, now() + ($4 * interval '1 second'), CASE WHEN $5 THEN now() ELSE NULL END)`,
      [createId(), user.id, hashOpaqueToken(token), SESSION_TTL_SECONDS, Boolean(user.is_super_admin && user.mfa_enabled_at)]);
    await options.database.query("UPDATE public.users SET last_login_at = now(), updated_at = now() WHERE id = $1", [user.id]);
    reply.header("set-cookie", sessionCookie(token, options.secureCookies));
    return reply.send({ message: "Signed in successfully.", ...(user.is_super_admin && !user.mfa_enabled_at ? { mfaSetupRequired: true } : {}) });
  });

  app.post("/auth/logout", async (request, reply) => {
    // Cookie-authenticated state changes require an exact same-origin Origin.
    if (!trustedOrigin(request.headers.origin, options.publicBaseUrl, request.tenant?.hostname)) {
      return reply.code(403).send({ error: "Forbidden", message: "A trusted browser origin is required." });
    }
    if (options.database) {
      const token = parseSessionCookie(request.headers.cookie);
      if (token) await options.database.query(
        "UPDATE public.user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
        [hashOpaqueToken(token)]);
    }
    reply.header("set-cookie", clearSessionCookie(options.secureCookies));
    return reply.code(204).send();
  });

  app.get("/auth/me", async (request, reply) => {
    if (!options.database) return unavailable(reply);
    const token = parseSessionCookie(request.headers.cookie);
    if (!token) return reply.code(401).send({ error: "Unauthenticated", message: "Sign in to continue." });
    const result = await options.database.query<{ id: string; email: string }>(
      `SELECT u.id, u.email FROM public.user_sessions s
       JOIN public.users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.idle_expires_at > now()
         AND u.status = 'active' AND u.email_verified_at IS NOT NULL LIMIT 1`,
      [hashOpaqueToken(token)]);
    const user = result.rows[0];
    if (!user) return reply.code(401).send({ error: "Unauthenticated", message: "Sign in to continue." });
    await options.database.query(
      "UPDATE public.user_sessions SET last_seen_at = now(), idle_expires_at = LEAST(expires_at, now() + interval '30 minutes') WHERE token_hash = $1 AND revoked_at IS NULL",
      [hashOpaqueToken(token)]);
    return reply.send({ user: { id: user.id, email: user.email } });
  });

  app.post("/auth/password/forgot", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(emailSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email address." });
    if (!options.database || !options.emailDelivery || !options.publicBaseUrl) return unavailable(reply);
    const result = await options.database.query<{ id: string; email: string }>(
      "SELECT id, email FROM public.users WHERE email_normalized = $1 AND status = 'active' LIMIT 1", [normalizeEmail(body.email)]);
    const user = result.rows[0];
    if (user) {
      try {
        const token = await createActionToken(options.database, user.id, "password_reset", PASSWORD_RESET_TTL_MS);
        const resetUrl = new URL("/reset-password", options.publicBaseUrl);
        resetUrl.searchParams.set("token", token);
        await options.emailDelivery.sendPasswordResetEmail({ email: user.email, resetUrl: resetUrl.toString() });
      } catch (error) { request.log.error({ err: error }, "Password-reset delivery failed"); }
    }
    return reply.code(202).send({ message: "If an eligible account exists, password-reset instructions will be sent." });
  });

  app.post("/auth/password/reset", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(resetSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid reset token and a password of at least 12 characters." });
    if (!options.database) return unavailable(reply);
    const passwordHash = await hashPassword(body.password);
    const result = await options.database.query<{ user_id: string }>(
      `WITH consumed AS (
         UPDATE public.auth_action_tokens SET consumed_at = now()
          WHERE token_hash = $1 AND purpose = 'password_reset'
            AND consumed_at IS NULL AND expires_at > now()
          RETURNING user_id
       ), changed_user AS (
         UPDATE public.users u SET password_hash = $2, updated_at = now()
          FROM consumed c WHERE u.id = c.user_id
          RETURNING u.id
       ), revoked_sessions AS (
         UPDATE public.user_sessions s SET revoked_at = now()
          FROM changed_user u WHERE s.user_id = u.id AND s.revoked_at IS NULL
          RETURNING s.id
       )
       SELECT id AS user_id FROM changed_user`,
      [hashOpaqueToken(body.token), passwordHash]);
    if (!result.rows[0]) return reply.code(400).send({ error: "Invalid Token", message: "The reset link is invalid or expired." });
    return reply.send({ message: "Password updated. Please sign in again." });
  });
}
