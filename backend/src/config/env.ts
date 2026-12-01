import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().url().optional(),
  DATABASE_SSL: z.enum(["true", "false"]).default("false"),
  AWS_REGION: z.string().min(1).optional(),
  AUTH_EMAIL_FROM: z.string().email().optional(),
  AUTH_PUBLIC_BASE_URL: z.string().url().optional(),
  MFA_ENCRYPTION_KEY: z.string().optional(),
  EMAIL_OUTBOX_ENCRYPTION_KEY: z.string().optional()
}).superRefine((value, ctx) => {
  if (value.NODE_ENV === "production" && !value.DATABASE_URL) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["DATABASE_URL"], message: "DATABASE_URL is required in production" });
  }
  if (value.NODE_ENV === "production" && !value.EMAIL_OUTBOX_ENCRYPTION_KEY) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["EMAIL_OUTBOX_ENCRYPTION_KEY"], message: "EMAIL_OUTBOX_ENCRYPTION_KEY is required in production" });
  }
  if (value.EMAIL_OUTBOX_ENCRYPTION_KEY && Buffer.from(value.EMAIL_OUTBOX_ENCRYPTION_KEY, "base64").length !== 32) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["EMAIL_OUTBOX_ENCRYPTION_KEY"], message: "EMAIL_OUTBOX_ENCRYPTION_KEY must be a base64-encoded 32-byte key" });
  }
  if (value.MFA_ENCRYPTION_KEY && Buffer.from(value.MFA_ENCRYPTION_KEY, "base64").length !== 32) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["MFA_ENCRYPTION_KEY"], message: "MFA_ENCRYPTION_KEY must be a base64-encoded 32-byte key" });
  }
});

export type AppConfig = {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";
  databaseUrl?: string;
  databaseSsl: boolean;
  awsRegion?: string;
  authEmailFrom?: string;
  authPublicBaseUrl?: string;
  mfaEncryptionKey?: string;
  emailOutboxEncryptionKey?: string;
};

export function loadConfig(
  source: NodeJS.ProcessEnv = process.env,
  options: { requireMfaEncryptionKey?: boolean } = {}
): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  if (parsed.data.NODE_ENV === "production" && options.requireMfaEncryptionKey !== false && !parsed.data.MFA_ENCRYPTION_KEY) {
    throw new Error("Invalid environment configuration: MFA_ENCRYPTION_KEY is required in production");
  }
  return {
    nodeEnv: parsed.data.NODE_ENV,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    logLevel: parsed.data.LOG_LEVEL,
    databaseUrl: parsed.data.DATABASE_URL,
    databaseSsl: parsed.data.DATABASE_SSL === "true",
    awsRegion: parsed.data.AWS_REGION,
    authEmailFrom: parsed.data.AUTH_EMAIL_FROM,
    authPublicBaseUrl: parsed.data.AUTH_PUBLIC_BASE_URL,
    mfaEncryptionKey: parsed.data.MFA_ENCRYPTION_KEY,
    emailOutboxEncryptionKey: parsed.data.EMAIL_OUTBOX_ENCRYPTION_KEY
  };
}
