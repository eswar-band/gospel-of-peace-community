import { describe, expect, it, vi } from "vitest";
import { enqueueSecurityEmail, processEmailOutboxBatch } from "../src/auth/email-outbox.js";
import type { AuthDatabase, EmailDelivery } from "../src/auth/auth-service.js";

const key = Buffer.alloc(32, 11).toString("base64");

describe("encrypted security email outbox", () => {
  it("stores an encrypted, deduplicated security message rather than plaintext", async () => {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [{ id: "queued-id" }] }));
    const database = { query } as unknown as AuthDatabase;
    const inserted = await enqueueSecurityEmail(database, key, {
      type: "mfa_reset", email: "admin@example.org", resetAt: "2026-12-01T12:00:00.000Z"
    }, "mfa-reset:admin:incident-1");
    expect(inserted).toBe(true);
    const values = query.mock.calls[0]?.[1] as unknown[];
    expect(values[1]).toBe("mfa_reset");
    expect(Buffer.isBuffer(values[3])).toBe(true);
    expect(Buffer.isBuffer(values[4])).toBe(true);
    expect(Buffer.isBuffer(values[5])).toBe(true);
    expect((values[3] as Buffer).toString("utf8")).not.toContain("admin@example.org");
    expect(query.mock.calls[0]?.[0]).toContain("ON CONFLICT (dedupe_key) DO NOTHING");
  });

  it("claims a message and marks it sent after successful provider delivery", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{
        id: "queued-id", message_type: "login_lockout", attempts: 1,
        ciphertext: Buffer.from("encrypted"), nonce: Buffer.alloc(12), tag: Buffer.alloc(16)
      }] })
      .mockResolvedValueOnce({ rows: [] });
    const database = { query } as unknown as AuthDatabase;
    const delivery: EmailDelivery = {
      sendVerificationEmail: vi.fn(), sendPasswordResetEmail: vi.fn(),
      sendLoginSecurityAlert: vi.fn().mockResolvedValue(undefined)
    };
    // Build a genuine encrypted row using the public enqueue helper, then
    // substitute its authenticated ciphertext into the worker's claim result.
    const payloadQuery = vi.fn(async (_sql: string, values?: unknown[]) => ({ rows: [{ id: "id" }].map(() => ({ values })) }));
    await enqueueSecurityEmail({ query: payloadQuery } as unknown as AuthDatabase, key, {
      type: "login_lockout", email: "admin@example.org", lockedUntil: "2026-12-01T12:15:00.000Z"
    }, "lockout:test");
    const values = payloadQuery.mock.calls[0]?.[1] as unknown[];
    query.mockReset()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{
        id: "queued-id", message_type: "login_lockout", attempts: 1,
        ciphertext: values[3], nonce: values[4], tag: values[5]
      }] })
      .mockResolvedValueOnce({ rows: [] });
    const processed = await processEmailOutboxBatch(database, delivery, key, "worker-1");
    expect(processed).toBe(1);
    expect(delivery.sendLoginSecurityAlert).toHaveBeenCalledWith({
      email: "admin@example.org", lockedUntil: "2026-12-01T12:15:00.000Z"
    });
    expect(query.mock.calls[2]?.[0]).toContain("status = 'sent'");
  });

  it("schedules bounded retry after a provider failure", async () => {
    const payloadQuery = vi.fn(async (_sql: string, values?: unknown[]) => ({ rows: [{ values }] }));
    await enqueueSecurityEmail({ query: payloadQuery } as unknown as AuthDatabase, key, {
      type: "mfa_reset", email: "admin@example.org", resetAt: "2026-12-01T12:00:00.000Z"
    }, "mfa-reset:test");
    const values = payloadQuery.mock.calls[0]?.[1] as unknown[];
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{
        id: "queued-id", message_type: "mfa_reset", attempts: 2,
        ciphertext: values[3], nonce: values[4], tag: values[5]
      }] })
      .mockResolvedValueOnce({ rows: [] });
    const delivery: EmailDelivery = {
      sendVerificationEmail: vi.fn(), sendPasswordResetEmail: vi.fn(),
      sendMfaResetAlert: vi.fn().mockRejectedValue(new Error("provider unavailable"))
    };
    await processEmailOutboxBatch({ query } as unknown as AuthDatabase, delivery, key, "worker-1");
    expect(query.mock.calls[2]?.[0]).toContain("attempts >= 8");
    expect(query.mock.calls[2]?.[0]).toContain("make_interval");
    expect(query.mock.calls[2]?.[1]?.[2]).toBe("Error");
  });
});
