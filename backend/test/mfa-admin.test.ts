import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config/env.js";

const config: AppConfig = {
  nodeEnv: "test",
  host: "127.0.0.1",
  port: 3001,
  logLevel: "silent",
  databaseSsl: false,
  authPublicBaseUrl: "https://church.example.org"
};

const actorCookie = `gpc_session=${"A".repeat(43)}`;
const targetId = "20000000-0000-4000-8000-000000000002";

describe("Super Admin MFA reset administration", () => {
  it("requires a recent MFA-authenticated Super Admin and atomically resets another Super Admin", async () => {
    const query = vi.fn(async (sql: string, values?: unknown[]) => {
      if (sql.includes("SELECT target.email")) return { rows: [{ email: "target@example.org" }] };
      if (sql.includes("WITH actor AS MATERIALIZED")) {
        return { rows: [{
          resource_id: targetId,
          sessions_revoked: "2",
          recovery_codes_invalidated: "8"
        }] };
      }
      return { rows: [] };
    });
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: `/auth/platform/super-admins/${targetId}/mfa/reset`,
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      reset: true,
      userId: targetId,
      sessionsRevoked: 2,
      recoveryCodesInvalidated: 8
    });
    expect(query).toHaveBeenCalledTimes(2);
    const [emailSql, emailValues] = query.mock.calls[0]!;
    expect(emailSql).toContain("JOIN public.user_mfa actor_mfa");
    expect(emailSql).toContain("JOIN public.user_mfa target_mfa");
    expect(emailSql).toContain("target.id <> actor.user_id");
    expect(emailSql).toContain("r.role_key = 'super_admin'");
    expect(emailSql).toContain("s.mfa_verified_at > now() - interval '10 minutes'");
    expect(emailValues?.[1]).toBe(targetId);
    const [sql, values] = query.mock.calls[1]!;
    expect(sql).toContain("s.mfa_verified_at > now() - interval '10 minutes'");
    expect(sql).toContain("u.id <> (SELECT user_id FROM actor)");
    expect(sql).toContain("UPDATE public.user_mfa_recovery_codes");
    expect(sql).toContain("UPDATE public.user_sessions");
    expect(sql).toContain("'super_admin.mfa.reset_by_admin'");
    expect(values?.[1]).toBe(targetId);
    await app.close();
  });

  it("does not disclose or reset an ineligible target or an actor without recent MFA", async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: `/auth/platform/super-admins/${targetId}/mfa/reset`,
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("MFA Reset Unavailable");
    await app.close();
  });

  it("validates the target identifier before querying the database", async () => {
    const query = vi.fn();
    const app = await buildApp({ config, authDatabase: { query } });
    const response = await app.inject({
      method: "POST",
      url: "/auth/platform/super-admins/not-a-uuid/mfa/reset",
      headers: { origin: "https://church.example.org", cookie: actorCookie }
    });

    expect(response.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
    await app.close();
  });
});
