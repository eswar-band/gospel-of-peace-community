import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { AuthDatabase, EmailDelivery } from "./auth-service.js";

export type SecurityEmailPayload =
  | { type: "login_lockout"; email: string; lockedUntil: string }
  | { type: "mfa_reset"; email: string; resetAt: string };

type EncryptedPayload = { ciphertext: Buffer; nonce: Buffer; tag: Buffer };
type OutboxRow = EncryptedPayload & { id: string; message_type: SecurityEmailPayload["type"]; attempts: number };

function encryptionKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("Email outbox encryption key must decode to 32 bytes");
  return key;
}

export function encryptSecurityEmailPayload(payload: SecurityEmailPayload, encodedKey: string): EncryptedPayload {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(encodedKey), nonce);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return { ciphertext, nonce, tag: cipher.getAuthTag() };
}

function decryptPayload(row: EncryptedPayload, encodedKey: string): SecurityEmailPayload {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(encodedKey), row.nonce);
  decipher.setAuthTag(row.tag);
  const plaintext = Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString("utf8");
  const value: unknown = JSON.parse(plaintext);
  if (typeof value !== "object" || value === null) throw new Error("Invalid queued email payload");
  const item = value as Record<string, unknown>;
  if (typeof item.email !== "string" || !item.email.includes("@")) throw new Error("Invalid queued email recipient");
  if (item.type === "login_lockout" && typeof item.lockedUntil === "string") {
    return { type: "login_lockout", email: item.email, lockedUntil: item.lockedUntil };
  }
  if (item.type === "mfa_reset" && typeof item.resetAt === "string") {
    return { type: "mfa_reset", email: item.email, resetAt: item.resetAt };
  }
  throw new Error("Unsupported queued email message");
}

export async function enqueueSecurityEmail(
  database: AuthDatabase,
  encodedKey: string,
  payload: SecurityEmailPayload,
  dedupeKey: string
): Promise<boolean> {
  const encrypted = encryptSecurityEmailPayload(payload, encodedKey);
  const result = await database.query<{ id: string }>(
    `INSERT INTO public.email_outbox
       (id, message_type, dedupe_key, payload_ciphertext, payload_nonce, payload_tag)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [randomUUID(), payload.type, dedupeKey, encrypted.ciphertext, encrypted.nonce, encrypted.tag]
  );
  return result.rows.length > 0;
}

export async function processEmailOutboxBatch(
  database: AuthDatabase,
  delivery: EmailDelivery,
  encodedKey: string,
  workerId = randomUUID(),
  batchSize = 10
): Promise<number> {
  await database.query(
    `UPDATE public.email_outbox
        SET status = 'dead', locked_until = NULL, locked_by = NULL,
            last_error_code = COALESCE(last_error_code, 'LeaseExpiredAfterFinalAttempt'), updated_at = now()
      WHERE status = 'sending' AND locked_until < now() AND attempts >= 8`
  );
  const claimed = await database.query<OutboxRow>(
    `WITH candidates AS (
       SELECT id FROM public.email_outbox
        WHERE attempts < 8 AND available_at <= now()
          AND (status = 'pending' OR (status = 'sending' AND locked_until < now()))
        ORDER BY available_at, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT $2
     )
     UPDATE public.email_outbox o
        SET status = 'sending', attempts = o.attempts + 1,
            locked_until = now() + interval '2 minutes', locked_by = $1, updated_at = now()
       FROM candidates c
      WHERE o.id = c.id
     RETURNING o.id, o.message_type, o.payload_ciphertext AS ciphertext,
               o.payload_nonce AS nonce, o.payload_tag AS tag, o.attempts`,
    [workerId, Math.max(1, Math.min(50, batchSize))]
  );

  for (const row of claimed.rows) {
    try {
      const payload = decryptPayload(row, encodedKey);
      if (payload.type !== row.message_type) throw new Error("Queued email type does not match authenticated payload");
      if (payload.type === "login_lockout") {
        if (!delivery.sendLoginSecurityAlert) throw new Error("Delivery adapter does not support login-lockout alerts");
        await delivery.sendLoginSecurityAlert({ email: payload.email, lockedUntil: payload.lockedUntil });
      } else {
        if (!delivery.sendMfaResetAlert) throw new Error("Delivery adapter does not support MFA-reset alerts");
        await delivery.sendMfaResetAlert({ email: payload.email, resetAt: payload.resetAt });
      }
      await database.query(
        `UPDATE public.email_outbox SET status = 'sent', sent_at = now(),
                locked_until = NULL, locked_by = NULL, last_error_code = NULL, updated_at = now()
          WHERE id = $1 AND status = 'sending' AND locked_by = $2`,
        [row.id, workerId]
      );
    } catch (error) {
      const errorCode = error instanceof Error ? error.name.slice(0, 80) : "DeliveryError";
      await database.query(
        `UPDATE public.email_outbox
            SET status = CASE WHEN attempts >= 8 THEN 'dead' ELSE 'pending' END,
                available_at = CASE WHEN attempts >= 8 THEN available_at
                  ELSE now() + make_interval(secs => LEAST(3600, 15 * power(2, GREATEST(0, attempts - 1)))::integer) END,
                locked_until = NULL, locked_by = NULL, last_error_code = $3, updated_at = now()
          WHERE id = $1 AND status = 'sending' AND locked_by = $2`,
        [row.id, workerId, errorCode]
      );
    }
  }
  return claimed.rows.length;
}
