import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";
import {
  normalizeRequestHostname,
  requireTenant,
  resolveTenantForHost
} from "../src/tenancy/tenant-resolver.js";

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3001,
  logLevel: "silent",
  databaseSsl: false
};

describe("health endpoints", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports liveness without requiring a database", async () => {
    const app = await buildApp({ config });
    const response = await app.inject({ method: "GET", url: "/health/live" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("reports not ready when no database is configured", async () => {
    const app = await buildApp({ config });
    const response = await app.inject({ method: "GET", url: "/health/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready", reason: "database_unconfigured" });
    await app.close();
  });

  it("reports readiness when PostgreSQL responds without tenant lookup", async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] }) };
    const tenantDatabase = { query: vi.fn() };
    const app = await buildApp({ config, database, tenantDatabase });
    const response = await app.inject({ method: "GET", url: "/health/ready" });

    expect(database.query).toHaveBeenCalledWith("SELECT 1");
    expect(tenantDatabase.query).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });

  it("returns a safe 503 response when PostgreSQL is unavailable", async () => {
    const database = { query: vi.fn().mockRejectedValue(new Error("private connection detail")) };
    const app = await buildApp({ config, database });
    const response = await app.inject({ method: "GET", url: "/health/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "not_ready" });
    expect(response.body).not.toContain("private connection detail");
    await app.close();
  });
});

describe("tenant hostname normalization", () => {
  it("normalizes case, a trailing dot, and a port", () => {
    expect(normalizeRequestHostname("Church.Example.ORG.:443")).toBe("church.example.org");
  });

  it("rejects missing, malformed, IP, and single-label hosts", () => {
    expect(normalizeRequestHostname(undefined)).toBeNull();
    expect(normalizeRequestHostname("not a hostname")).toBeNull();
    expect(normalizeRequestHostname("127.0.0.1:3001")).toBeNull();
    expect(normalizeRequestHostname("localhost:3001")).toBeNull();
    expect(normalizeRequestHostname("one.example.test, two.example.test")).toBeNull();
  });

  it("does not accept a hostname supplied as an array", () => {
    expect(normalizeRequestHostname(["church.example.org"])).toBeNull();
  });
});

describe("tenant resolution", () => {
  it("resolves only an active verified hostname using a parameterized query", async () => {
    const database = {
      query: vi.fn().mockResolvedValue({
        rows: [{
          tenant_id: "10000000-0000-4000-8000-000000000001",
          slug: "church-a",
          hostname: "church.example.org"
        }]
      })
    };

    const tenant = await resolveTenantForHost("Church.Example.Org:443", database);

    expect(database.query).toHaveBeenCalledWith(
      expect.stringContaining("d.verification_status = 'verified'"),
      ["church.example.org"]
    );
    expect(tenant).toEqual({
      tenantId: "10000000-0000-4000-8000-000000000001",
      slug: "church-a",
      hostname: "church.example.org"
    });
  });

  it("fails closed when no active verified domain is found", async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [] }) };

    await expect(resolveTenantForHost("unknown.example.org", database)).resolves.toBeNull();
  });

  it("fails closed when the lookup returns ambiguous rows", async () => {
    const database = {
      query: vi.fn().mockResolvedValue({
        rows: [
          { tenant_id: "tenant-a", slug: "a", hostname: "same.example.org" },
          { tenant_id: "tenant-b", slug: "b", hostname: "same.example.org" }
        ]
      })
    };

    await expect(resolveTenantForHost("same.example.org", database)).resolves.toBeNull();
  });

  it("does not query the database for an invalid hostname", async () => {
    const database = { query: vi.fn() };

    await expect(resolveTenantForHost("localhost", database)).resolves.toBeNull();
    expect(database.query).not.toHaveBeenCalled();
  });
});

describe("tenant-scoped route guard", () => {
  it("allows a resolved tenant and rejects an unknown host", async () => {
    const database = {
      query: vi.fn(async (_sql: string, values: unknown[]) => ({
        rows: values[0] === "church.example.org"
          ? [{
              tenant_id: "10000000-0000-4000-8000-000000000001",
              slug: "church-a",
              hostname: "church.example.org"
            }]
          : []
      }))
    };
    const app = await buildApp({ config, tenantDatabase: database });

    app.get("/tenant-only", { preHandler: requireTenant }, async request => ({
      tenantId: request.tenant?.tenantId
    }));

    const allowed = await app.inject({
      method: "GET",
      url: "/tenant-only",
      headers: { host: "church.example.org" }
    });
    const denied = await app.inject({
      method: "GET",
      url: "/tenant-only",
      headers: {
        host: "unknown.example.org",
        "x-forwarded-host": "church.example.org"
      }
    });

    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({
      tenantId: "10000000-0000-4000-8000-000000000001"
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.json()).toEqual({
      error: "Tenant Not Found",
      message: "This site is not available."
    });
    await app.close();
  });
});
