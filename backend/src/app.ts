import Fastify, { type FastifyInstance } from "fastify";
import type { AppConfig } from "./config/env.js";
import { registerHealthRoutes, type DatabaseHealthCheck } from "./routes/health.js";

export interface BuildAppOptions {
  config: AppConfig;
  database?: DatabaseHealthCheck;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: options.config.logLevel,
      redact: ["req.headers.authorization", "req.headers.cookie"]
    },
    disableRequestLogging: false
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error({ err: error }, "Unhandled request error");
    const statusCode = error.statusCode && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 500;
    return reply.code(statusCode).send({
      error: statusCode === 500 ? "Internal Server Error" : error.name,
      message: statusCode === 500 ? "An unexpected error occurred" : error.message
    });
  });

  await registerHealthRoutes(app, options.database);
  return app;
}
