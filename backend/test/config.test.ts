import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/env.js";

describe("environment configuration", () => {
  const productionEnv = {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://user:password@localhost:5432/gpc",
    EMAIL_OUTBOX_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64")
  } as NodeJS.ProcessEnv;

  it("requires MFA encryption for the API by default", () => {
    expect(() => loadConfig(productionEnv)).toThrow("MFA_ENCRYPTION_KEY is required in production");
  });

  it("allows the least-privilege email worker to omit the unused MFA encryption key", () => {
    const config = loadConfig(productionEnv, { requireMfaEncryptionKey: false });
    expect(config.nodeEnv).toBe("production");
    expect(config.emailOutboxEncryptionKey).toBe(productionEnv.EMAIL_OUTBOX_ENCRYPTION_KEY);
    expect(config.mfaEncryptionKey).toBeUndefined();
  });
});
