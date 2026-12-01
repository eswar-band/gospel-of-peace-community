import { randomUUID } from "node:crypto";
import type { TransactionClient } from "./tenant-authorization.js";

export interface AuditEvent {
  tenantId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId?: string;
  outcome: "success" | "denied" | "failure";
  metadata?: Record<string, string | number | boolean | null>;
  correlationId?: string;
}

// Call within the same transaction as the protected operation where possible.
// Never include passwords, session tokens, MFA secrets, recovery codes or raw PII.
export async function writeAuditEvent(client: TransactionClient, event: AuditEvent): Promise<void> {
  await client.query(
    `INSERT INTO public.audit_logs
      (id, tenant_id, actor_user_id, action, resource_type, resource_id, outcome, correlation_id, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
    [randomUUID(), event.tenantId, event.actorUserId, event.action, event.resourceType,
      event.resourceId ?? null, event.outcome, event.correlationId ?? null,
      JSON.stringify(event.metadata ?? {})]
  );
}

export interface PlatformAuditDatabase {
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export async function writePlatformAuditEvent(
  database: PlatformAuditDatabase,
  actorUserId: string,
  action: string,
  outcome: "success" | "denied" | "failure",
  metadata: Record<string, string | number | boolean | null> = {}
): Promise<void> {
  await database.query(
    `INSERT INTO public.audit_logs
      (id, tenant_id, actor_user_id, action, resource_type, outcome, metadata)
     VALUES ($1, NULL, $2, $3, 'platform_security', $4, $5::jsonb)`,
    [randomUUID(), actorUserId, action, outcome, JSON.stringify(metadata)]
  );
}
