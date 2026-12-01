import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { AppConfig } from "./config/env.js";
import { registerHealthRoutes, type DatabaseHealthCheck } from "./routes/health.js";
import { registerAuthRoutes } from "./auth/routes.js";
import type { AuthDatabase, EmailDelivery } from "./auth/auth-service.js";
import {
  resolveTenantForHost,
  type TenantResolutionDatabase
} from "./tenancy/tenant-resolver.js";

export interface BuildAppOptions {
  config: AppConfig;
  database?: DatabaseHealthCheck;
  tenantDatabase?: TenantResolutionDatabase;
  authDatabase?: AuthDatabase;
  emailDelivery?: EmailDelivery;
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
    // Health probes must remain independent of tenant-domain lookup.
    if (request.url === "/health/live" || request.url === "/health/ready") {
      return;
    }

    // Resolve from the direct Host header only. Do not use client-controlled
    // tenant IDs or forwarded-host headers as tenant identity.
    request.tenant = await resolveTenantForHost(
      request.headers.host,
      options.tenantDatabase
    );
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "Unhandled request error");

    // Fastify's error-handler value is treated as unknown by strict TypeScript
    // settings. Narrow it before reading optional HTTP error properties.
    const errorDetails =
      typeof error === "object" && error !== null
        ? error as { statusCode?: unknown; name?: unknown; message?: unknown }
        : {};

    const candidateStatus = errorDetails.statusCode;
    const statusCode =
      typeof candidateStatus === "number" &&
      candidateStatus >= 400 &&
      candidateStatus < 500
        ? candidateStatus
        : 500;

    const errorName =
      typeof errorDetails.name === "string" ? errorDetails.name : "Request Error";
    const errorMessage =
      typeof errorDetails.message === "string"
        ? errorDetails.message
        : "An unexpected error occurred";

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
    publicBaseUrl: options.config.authPublicBaseUrl
  });
  return app;
}
