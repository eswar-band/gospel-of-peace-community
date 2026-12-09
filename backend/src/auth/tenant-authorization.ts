import type { FastifyInstance, FastifyRequest } from "fastify";
import { parseSessionCookie, hashOpaqueToken } from "./auth-service.js";
import type { ResolvedTenant } from "../tenancy/tenant-resolver.js";

export interface TransactionClient {
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: Row[] }>;
  release(): void;
}
export interface TransactionalDatabase {
  connect(): Promise<TransactionClient>;
}
export type TenantRole = "super_admin" | "church_admin" | "member";
export interface TenantAuthorizationContext {
  userId: string;
  email: string;
  tenantId: string;
  tenantSlug: string;
  role: TenantRole;
}
export type AuthorizationResult =
  | { status: "authorized"; context: TenantAuthorizationContext }
  | { status: "unauthenticated" | "tenant_missing" | "forbidden" };

export async function resolveTenantAuthorization(
  request: FastifyRequest,
  database?: TransactionalDatabase,
  withinTenantTransaction?: (client: TransactionClient, context: TenantAuthorizationContext) => Promise<void>
): Promise<AuthorizationResult> {
  const tenant: ResolvedTenant | null = request.tenant;
  if (!tenant) return { status: "tenant_missing" };
  const token = parseSessionCookie(request.headers.cookie);
  if (!token) return { status: "unauthenticated" };
  if (!database) return { status: "unauthenticated" };

  const client = await database.connect();
  try {
    await client.query("BEGIN");
    // SET LOCAL semantics: the tenant ID is parameterized and cleared at transaction end.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.tenantId]);
    const session = await client.query<{ user_id: string; email: string; mfa_verified_at: Date | null }>(
      `SELECT u.id AS user_id, u.email, s.mfa_verified_at
         FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.idle_expires_at > now()
          AND u.status = 'active' AND u.email_verified_at IS NOT NULL
          AND (NOT EXISTS (
                 SELECT 1 FROM public.user_mfa m
                  WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL
               ) OR s.mfa_verified_at > now() - interval '10 minutes')
        LIMIT 1`, [hashOpaqueToken(token)]);
    const user = session.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      return { status: "unauthenticated" };
    }
    const platformRole = await client.query<{ role_key: string }>(
      "SELECT role_key FROM public.platform_user_roles WHERE user_id = $1 AND role_key = 'super_admin' LIMIT 1",
      [user.user_id]);
    let role: TenantRole;
    if (platformRole.rows[0]) {
      const mfa = await client.query<{ enabled_at: Date | null }>(
        "SELECT enabled_at FROM public.user_mfa WHERE user_id = $1 LIMIT 1", [user.user_id]);
      if (!mfa.rows[0]?.enabled_at || !user.mfa_verified_at) {
        await client.query("ROLLBACK");
        return { status: "forbidden" };
      }
      role = "super_admin";
    } else {
      const membership = await client.query<{ role_key: TenantRole }>(
        `SELECT role_key FROM public.tenant_memberships
          WHERE tenant_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [tenant.tenantId, user.user_id]);
      const memberRole = membership.rows[0]?.role_key;
      if (memberRole !== "church_admin" && memberRole !== "member") {
        await client.query("ROLLBACK");
        return { status: "forbidden" };
      }
      role = memberRole;
    }
    const context: TenantAuthorizationContext = {
      userId: user.user_id, email: user.email, tenantId: tenant.tenantId,
      tenantSlug: tenant.slug, role
    };
    // Tenant-owned SQL must run inside this callback so the transaction-local
    // RLS context remains active for the entire protected operation.
    await client.query("UPDATE public.user_sessions SET last_seen_at = now(), idle_expires_at = LEAST(expires_at, now() + interval '30 minutes') WHERE token_hash = $1 AND revoked_at IS NULL", [hashOpaqueToken(token)]);
    if (withinTenantTransaction) await withinTenantTransaction(client, context);
    await client.query("COMMIT");
    return { status: "authorized", context };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
    throw error;
  } finally {
    client.release();
  }
}

export function tenantAuthorizationError(status: AuthorizationResult["status"]): { statusCode: number; body: { error: string; message: string } } {
  if (status === "tenant_missing") return { statusCode: 404, body: { error: "Tenant Not Found", message: "This site is not available." } };
  if (status === "unauthenticated") return { statusCode: 401, body: { error: "Unauthenticated", message: "Sign in to continue." } };
  return { statusCode: 403, body: { error: "Forbidden", message: "An active membership is required for this church." } };
}

export async function registerTenantAuthorizationRoutes(app: FastifyInstance, database?: TransactionalDatabase): Promise<void> {
  app.get("/tenant/context", async (request, reply) => {
    const result = await resolveTenantAuthorization(request, database);
    if (result.status !== "authorized") {
      const failure = tenantAuthorizationError(result.status);
      return reply.code(failure.statusCode).send(failure.body);
    }
    return reply.send({ tenant: { id: result.context.tenantId, slug: result.context.tenantSlug }, user: {
      id: result.context.userId, email: result.context.email, role: result.context.role
    }});
  });
}
