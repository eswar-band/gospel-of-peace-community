import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface ResolvedTenant {
  tenantId: string;
  slug: string;
  hostname: string;
}

export interface TenantDomainRecord {
  tenant_id: string;
  slug: string;
  hostname: string;
}

export interface TenantResolutionDatabase {
  query(
    sql: string,
    values: unknown[]
  ): Promise<{ rows: TenantDomainRecord[] }>;
}

/**
 * Normalize the direct Host header. Forwarded host headers are deliberately
 * ignored: proxy headers must never select a tenant unless a trusted-proxy
 * configuration is designed and reviewed separately.
 */
export function normalizeRequestHostname(hostHeader: string | string[] | undefined): string | null {
  if (typeof hostHeader !== "string" || hostHeader.length === 0 || hostHeader.length > 512) {
    return null;
  }

  const candidate = hostHeader.trim();
  if (!candidate || candidate.includes(",") || /[\s/@\\]/.test(candidate)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(`http://${candidate}`);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return null;
  }

  const hostname = domainToASCII(parsed.hostname.toLowerCase().replace(/\.$/, ""));
  if (!hostname || hostname.length > 253 || isIP(hostname) !== 0) {
    return null;
  }

  const labels = hostname.split(".");
  if (labels.length < 2 || labels.some(label =>
    label.length < 1 ||
    label.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  )) {
    // Single-label hosts and localhost are not tenant domains.
    return null;
  }

  return hostname;
}

export async function resolveTenantForHost(
  hostHeader: string | string[] | undefined,
  database?: TenantResolutionDatabase
): Promise<ResolvedTenant | null> {
  const hostname = normalizeRequestHostname(hostHeader);
  if (!hostname || !database) {
    return null;
  }

  const result = await database.query(
    `SELECT t.id AS tenant_id, t.slug, d.hostname
       FROM public.tenant_domains AS d
       JOIN public.tenants AS t ON t.id = d.tenant_id
      WHERE d.hostname = $1
        AND d.verification_status = 'verified'
        AND d.lifecycle_status = 'active'
        AND t.status = 'active'
      LIMIT 2`,
    [hostname]
  );

  // A hostname is unique in the schema. Fail closed if data is inconsistent.
  if (result.rows.length !== 1) {
    return null;
  }

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  return {
    tenantId: row.tenant_id,
    slug: row.slug,
    hostname: row.hostname
  };
}

declare module "fastify" {
  interface FastifyRequest {
    tenant: ResolvedTenant | null;
  }
}

/** Attach this as a preHandler to every tenant-scoped route. */
export async function requireTenant(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (!request.tenant) {
    await reply.code(404).send({
      error: "Tenant Not Found",
      message: "This site is not available."
    });
  }
}
