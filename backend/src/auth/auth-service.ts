import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Algorithm, hash, verify } from "@node-rs/argon2";

export const SESSION_COOKIE_NAME = "gpc_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

export interface AuthQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
}

export interface AuthTransactionClient {
  query<Row = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ): Promise<AuthQueryResult<Row>>;
  release(): void;
}

export interface AuthDatabase {
  query<Row = Record<string, unknown>>(
    sql: string,
    values?: unknown[]
  ): Promise<AuthQueryResult<Row>>;
  // Optional to keep lightweight query-only test doubles compatible.
  // Production authentication state changes must use withAuthTransaction.
  connect?(): Promise<AuthTransactionClient>;
}

/**
 * Runs platform authentication work in a dedicated transaction.
 * Deliberately does not set app.tenant_id: platform auth tables are global,
 * and tenant context must only be established by tenant authorization.
 */
export async function withAuthTransaction<T>(
  database: AuthDatabase,
  operation: (client: AuthTransactionClient) => Promise<T>
): Promise<T> {
  if (!database.connect) {
    throw new Error("Authentication database transactions are not available");
  }

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Preserve the original operation or commit error.
    }
    throw error;
  } finally {
    client.release();
  }
}

export interface EmailDelivery {
  sendVerificationEmail(input: { email: string; verificationUrl: string }): Promise<void>;
  sendPasswordResetEmail(input: { email: string; resetUrl: string }): Promise<void>;
  sendLoginSecurityAlert?(input: { email: string; lockedUntil: string }): Promise<void>;
  sendMfaResetAlert?(input: { email: string; resetAt: string }): Promise<void>;
}

export interface AuthUser {
  id: string;
  email: string;
  emailVerified: boolean;
  status: string;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  email: string;
  email_verified_at: Date | string | null;
  status: string;
}

export function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

export function createOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

export function safeTokenEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createId(): string {
  return randomUUID();
}

export async function hashPassword(password: string): Promise<string> {
  return hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1
  });
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// One valid Argon2id hash keeps unknown-account login attempts on a similar
// password-verification path without storing or exposing a real credential.
export const DUMMY_PASSWORD_HASH = hashPassword("gpc-dummy-password-not-for-authentication");

export async function findSessionUser(
  database: AuthDatabase,
  sessionToken: string
): Promise<AuthUser | null> {
  const result = await database.query<SessionRecord>(
    `SELECT s.id, s.user_id, u.email, u.email_verified_at, u.status
       FROM public.user_sessions AS s
       JOIN public.users AS u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND s.idle_expires_at > now()
        AND u.status = 'active'
        AND u.email_verified_at IS NOT NULL
      LIMIT 1`,
    [hashOpaqueToken(sessionToken)]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.user_id,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    status: row.status
  };
}

export function parseSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== SESSION_COOKIE_NAME) continue;
    const value = part.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{40,64}$/.test(value) ? value : null;
  }
  return null;
}

export function sessionCookie(token: string, secure: boolean): string {
  return [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SECONDS}`,
    ...(secure ? ["Secure"] : [])
  ].join("; ");
}

export function clearSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    ...(secure ? ["Secure"] : [])
  ].join("; ");
}
