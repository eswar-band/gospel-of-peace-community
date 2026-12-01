import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { AppConfig } from "./config/env.js";
import { registerHealthRoutes, type DatabaseHealthCheck } from "./routes/health.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { registerMfaRoutes } from "./auth/mfa-routes.js";
import { registerTenantAuthorizationRoutes } from "./auth/tenant-authorization.js";
import type { AuthDatabase, EmailDelivery } from "./auth/auth-service.js";
import type { TransactionalDatabase } from "./auth/tenant-authorization.js";
import {
  resolveTenantForHost,
  type TenantResolutionDatabase
} from "./tenancy/tenant-resolver.js";

export interface BuildAppOptions {
  config: AppConfig;
  database?: DatabaseHealthCheck;
  tenantDatabase?: TenantResolutionDatabase;
  authDatabase?: AuthDatabase;
  authorizationDatabase?: TransactionalDatabase;
  emailDelivery?: EmailDelivery;
  emailOutboxEncryptionKey?: string;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: options.config.logLevel,
      redact: ["req.headers.authorization", "req.headers.cookie"]
    },
    disableRequestLogging: false
  });

  await app.register(rateLimit, { global: true, max: 100, timeWindow: "1 minute" });

  app.decorateRequest("tenant", null);
  app.addHook("onRequest", async request => {
    if (request.url === "/health/live" || request.url === "/health/ready") return;
    request.tenant = await resolveTenantForHost(request.headers.host, options.tenantDatabase);
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "Unhandled request error");
    const details = typeof error === "object" && error !== null
      ? error as { statusCode?: unknown; name?: unknown; message?: unknown }
      : {};
    const candidate = details.statusCode;
    const statusCode = typeof candidate === "number" && candidate >= 400 && candidate < 500
      ? candidate : 500;
    const errorName = typeof details.name === "string" ? details.name : "Request Error";
    const errorMessage = typeof details.message === "string" ? details.message : "An unexpected error occurred";
    return reply.code(statusCode).send({
      error: statusCode === 500 ? "Internal Server Error" : errorName,
      message: statusCode === 500 ? "An unexpected error occurred" : errorMessage
    });
  });

  await registerHealthRoutes(app, options.database);
  await registerAuthRoutes(app, {
    database: options.authDatabase,
    emailDelivery: options.emailDelivery,
    secureCookies: options.config.nodeEnv === "production",
    publicBaseUrl: options.config.authPublicBaseUrl,
    mfaEncryptionKey: options.config.mfaEncryptionKey,
    emailOutboxEncryptionKey: options.config.emailOutboxEncryptionKey
  });
  await registerMfaRoutes(app, { database: options.authDatabase, encryptionKey: options.config.mfaEncryptionKey, emailOutboxEncryptionKey: options.config.emailOutboxEncryptionKey });
  await registerTenantAuthorizationRoutes(app, options.authorizationDatabase);
  return app;
}
