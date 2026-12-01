import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  createId,
  createOpaqueToken,
  EMAIL_VERIFICATION_TTL_MS,
  hashOpaqueToken,
  hashPassword,
  normalizeEmail,
  PASSWORD_RESET_TTL_MS,
  parseSessionCookie,
  SESSION_TTL_SECONDS,
  sessionCookie,
  clearSessionCookie,
  verifyPassword,
  DUMMY_PASSWORD_HASH,
  type AuthDatabase,
  type EmailDelivery
} from "./auth-service.js";

const registerSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(12).max(128)
}).strict();
const emailSchema = z.object({ email: z.string().email().max(320) }).strict();
const tokenSchema = z.object({ token: z.string().min(40).max(64) }).strict();
const resetSchema = z.object({
  token: z.string().min(40).max(64),
  password: z.string().min(12).max(128)
}).strict();
const loginSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(128)
}).strict();

export interface AuthRouteOptions {
  database?: AuthDatabase;
  emailDelivery?: EmailDelivery;
  secureCookies: boolean;
  publicBaseUrl?: string;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T | null {
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

function unavailable(reply: FastifyReply): FastifyReply {
  return reply.code(503).send({
    error: "Authentication Unavailable",
    message: "Authentication is not configured."
  });
}

async function createActionToken(
  database: AuthDatabase,
  userId: string,
  purpose: "email_verification" | "password_reset",
  ttlMs: number
): Promise<string> {
  const token = createOpaqueToken();
  await database.query(
    `INSERT INTO public.auth_action_tokens
       (id, user_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + ($5 * interval '1 millisecond'))`,
    [createId(), userId, purpose, hashOpaqueToken(token), ttlMs]
  );
  return token;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthRouteOptions
): Promise<void> {
  app.post("/auth/register", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(registerSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email and a password of at least 12 characters." });
    if (!options.database || !options.emailDelivery || !options.publicBaseUrl) return unavailable(reply);

    const email = normalizeEmail(body.email);
    const existing = await options.database.query<{ id: string }>(
      "SELECT id FROM public.users WHERE email_normalized = $1 LIMIT 1",
      [email]
    );
    if (existing.rows.length) {
      return reply.code(202).send({ message: "If the address can be registered, verification instructions will be sent." });
    }

    const userId = createId();
    const passwordHash = await hashPassword(body.password);
    try {
      await options.database.query(
        `INSERT INTO public.users
           (id, email, email_normalized, password_hash, status)
         VALUES ($1, $2, $3, $4, 'pending_verification')`,
        [userId, email, email, passwordHash]
      );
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
    const tokenHash = hashOpaqueToken(body.token);
    const result = await options.database.query<{ id: string; user_id: string }>(
      `UPDATE public.auth_action_tokens
          SET consumed_at = now()
        WHERE token_hash = $1 AND purpose = 'email_verification'
          AND consumed_at IS NULL AND expires_at > now()
      RETURNING id, user_id`,
      [tokenHash]
    );
    const action = result.rows[0];
    if (!action) return reply.code(400).send({ error: "Invalid Token", message: "The verification link is invalid or expired." });
    await options.database.query(
      `UPDATE public.users
          SET email_verified_at = COALESCE(email_verified_at, now()),
              status = CASE WHEN status = 'pending_verification' THEN 'active' ELSE status END,
              updated_at = now()
        WHERE id = $1`,
      [action.user_id]
    );
    return reply.send({ message: "Email address verified. You can now sign in." });
  });

  app.post("/auth/login", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(loginSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email and password." });
    if (!options.database) return unavailable(reply);
    const email = normalizeEmail(body.email);
    const result = await options.database.query<{ id: string; password_hash: string | null; status: string; email_verified_at: Date | string | null }>(
      `SELECT id, password_hash, status, email_verified_at
         FROM public.users WHERE email_normalized = $1 LIMIT 1`,
      [email]
    );
    const user = result.rows[0];
    const passwordHashToCheck = user?.password_hash ?? await DUMMY_PASSWORD_HASH;
    const passwordValid = await verifyPassword(passwordHashToCheck, body.password);
    if (!user || !passwordValid || user.status !== "active" || !user.email_verified_at) {
      return reply.code(401).send({ error: "Invalid Credentials", message: "Email or password is incorrect, or the account is not verified." });
    }

    const token = createOpaqueToken();
    await options.database.query(
      `INSERT INTO public.user_sessions
         (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + ($4 * interval '1 second'))`,
      [createId(), user.id, hashOpaqueToken(token), SESSION_TTL_SECONDS]
    );
    await options.database.query(
      "UPDATE public.users SET last_login_at = now(), updated_at = now() WHERE id = $1",
      [user.id]
    );
    reply.header("set-cookie", sessionCookie(token, options.secureCookies));
    return reply.send({ message: "Signed in successfully." });
  });

  app.post("/auth/logout", async (request, reply) => {
    if (options.database) {
      const token = parseSessionCookie(request.headers.cookie);
      if (token) {
        await options.database.query(
          "UPDATE public.user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
          [hashOpaqueToken(token)]
        );
      }
    }
    reply.header("set-cookie", clearSessionCookie(options.secureCookies));
    return reply.code(204).send();
  });

  app.get("/auth/me", async (request, reply) => {
    if (!options.database) return unavailable(reply);
    const token = parseSessionCookie(request.headers.cookie);
    if (!token) return reply.code(401).send({ error: "Unauthenticated", message: "Sign in to continue." });
    const result = await options.database.query<{ id: string; email: string; status: string }>(
      `SELECT u.id, u.email, u.status
         FROM public.user_sessions AS s
         JOIN public.users AS u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
          AND u.status = 'active' AND u.email_verified_at IS NOT NULL
        LIMIT 1`,
      [hashOpaqueToken(token)]
    );
    const user = result.rows[0];
    if (!user) return reply.code(401).send({ error: "Unauthenticated", message: "Sign in to continue." });
    return reply.send({ user: { id: user.id, email: user.email } });
  });

  app.post("/auth/password/forgot", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(emailSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid email address." });
    if (!options.database || !options.emailDelivery || !options.publicBaseUrl) return unavailable(reply);
    const email = normalizeEmail(body.email);
    const result = await options.database.query<{ id: string; email: string }>(
      "SELECT id, email FROM public.users WHERE email_normalized = $1 AND status = 'active' LIMIT 1",
      [email]
    );
    const user = result.rows[0];
    if (user) {
      try {
        const token = await createActionToken(options.database, user.id, "password_reset", PASSWORD_RESET_TTL_MS);
        const resetUrl = new URL("/reset-password", options.publicBaseUrl);
        resetUrl.searchParams.set("token", token);
        await options.emailDelivery.sendPasswordResetEmail({ email: user.email, resetUrl: resetUrl.toString() });
      } catch (error) {
        request.log.error({ err: error }, "Password-reset delivery failed");
      }
    }
    return reply.code(202).send({ message: "If an eligible account exists, password-reset instructions will be sent." });
  });

  app.post("/auth/password/reset", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
    const body = parseBody(resetSchema, request.body);
    if (!body) return reply.code(400).send({ error: "Invalid Request", message: "Provide a valid reset token and a password of at least 12 characters." });
    if (!options.database) return unavailable(reply);
    const tokenHash = hashOpaqueToken(body.token);
    const result = await options.database.query<{ id: string; user_id: string }>(
      `UPDATE public.auth_action_tokens
          SET consumed_at = now()
        WHERE token_hash = $1 AND purpose = 'password_reset'
          AND consumed_at IS NULL AND expires_at > now()
      RETURNING id, user_id`,
      [tokenHash]
    );
    const action = result.rows[0];
    if (!action) return reply.code(400).send({ error: "Invalid Token", message: "The reset link is invalid or expired." });
    const passwordHash = await hashPassword(body.password);
    await options.database.query(
      "UPDATE public.users SET password_hash = $1, updated_at = now() WHERE id = $2",
      [passwordHash, action.user_id]
    );
    await options.database.query(
      "UPDATE public.user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
      [action.user_id]
    );
    return reply.send({ message: "Password updated. Please sign in again." });
  });
}

