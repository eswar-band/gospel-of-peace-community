import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";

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

  it("reports readiness when PostgreSQL responds", async () => {
    const database = { query: vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] }) };
    const app = await buildApp({ config, database });
    const response = await app.inject({ method: "GET", url: "/health/ready" });

    expect(database.query).toHaveBeenCalledWith("SELECT 1");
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
