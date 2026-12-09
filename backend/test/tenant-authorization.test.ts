import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";

const config: AppConfig = {
  nodeEnv: "test", host: "127.0.0.1", port: 3001, logLevel: "silent",
  databaseSsl: false, authPublicBaseUrl: "https://church.example.org"
};
const tenant = { tenantId: "10000000-0000-4000-8000-000000000001", slug: "church-a", hostname: "church.example.org" };
const cookie = `gpc_session=${"A".repeat(43)}`;

function authorizationDatabase(role: "church_admin" | "member" | "none" | "super_admin", mfaEnabled = true, mfaFresh = true) {
  const statements: string[] = [];
  const queryValues: unknown[][] = [];
  const client = {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      statements.push(sql);
      queryValues.push(values);
      if (sql.includes("FROM public.user_sessions")) {
        if (role === "super_admin" && !mfaFresh && sql.includes("s.mfa_verified_at > now() - interval '10 minutes'")) return { rows: [] };
        return { rows: [{ user_id: "user-1", email: "person@example.org", mfa_verified_at: new Date() }] };
      }
      if (sql.includes("FROM public.platform_user_roles")) return { rows: role === "super_admin" ? [{ role_key: "super_admin" }] : [] };
      if (sql.includes("FROM public.user_mfa")) return { rows: mfaEnabled ? [{ enabled_at: new Date() }] : [] };
      if (sql.includes("FROM public.user_mfa")) return { rows: mfaEnabled ? [{ enabled_at: new Date() }] : [] };
      if (sql.includes("FROM public.tenant_memberships")) return { rows: role === "church_admin" || role === "member" ? [{ role_key: role }] : [] };
      return { rows: [] };
    }),
    release: vi.fn()
  };
  return { database: { connect: vi.fn().mockResolvedValue(client) }, client, statements, queryValues };
}

describe("tenant authorization", () => {
  it("sets transaction-local tenant context before checking active membership", async () => {
    const auth = authorizationDatabase("church_admin");
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.role).toBe("church_admin");
    const setContext = auth.statements.findIndex(sql => sql.includes("set_config('app.tenant_id'"));
    const membershipCheck = auth.statements.findIndex(sql => sql.includes("FROM public.tenant_memberships"));
    expect(setContext).toBeGreaterThan(-1);
    expect(membershipCheck).toBeGreaterThan(setContext);
    expect(auth.statements).toContain("COMMIT");
    expect(auth.client.release).toHaveBeenCalledOnce();
    await app.close();
  });

  it("includes the resolved tenant ID explicitly in the membership lookup", async () => {
    const auth = authorizationDatabase("church_admin");
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(200);
    const index = auth.statements.findIndex(sql => sql.includes("FROM public.tenant_memberships"));
    expect(auth.statements[index]).toContain("tenant_id = $1 AND user_id = $2");
    expect(auth.queryValues[index]).toEqual([tenant.tenantId, "user-1"]);
    await app.close();
  });

  it("denies Super Admin tenant access when MFA verification is older than ten minutes", async () => {
    const auth = authorizationDatabase("super_admin", true, false);
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(401);
    expect(auth.statements.some(sql => sql.includes("s.mfa_verified_at > now() - interval '10 minutes'"))).toBe(true);
    await app.close();
  });

  it("denies a signed-in user without an active membership", async () => {
    const auth = authorizationDatabase("none");
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(403);
    expect(auth.client.release).toHaveBeenCalledOnce();
    await app.close();
  });

  it("rejects requests without a valid tenant or session", async () => {
    const auth = authorizationDatabase("member");
    const app = await buildApp({ config, authorizationDatabase: auth.database as never });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: "unknown.example.org" } });
    expect(response.statusCode).toBe(404);
    expect(auth.database.connect).not.toHaveBeenCalled();
    await app.close();
  });

  it("denies Super Admin authorization until MFA is enrolled", async () => {
    const auth = authorizationDatabase("super_admin", false);
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(403);
    expect(auth.statements).toContain("ROLLBACK");
    await app.close();
  });

  it("recognizes a platform Super Admin independently of tenant membership", async () => {
    const auth = authorizationDatabase("super_admin");
    const app = await buildApp({
      config,
      tenantDatabase: { query: vi.fn().mockResolvedValue({ rows: [{ tenant_id: tenant.tenantId, slug: tenant.slug, hostname: tenant.hostname }] }) },
      authorizationDatabase: auth.database as never
    });
    const response = await app.inject({ method: "GET", url: "/tenant/context", headers: { host: tenant.hostname, cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.role).toBe("super_admin");
    await app.close();
  });
});
