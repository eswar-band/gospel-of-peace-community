import type { FastifyInstance } from "fastify";

export interface DatabaseHealthCheck {
  query: (sql: string) => Promise<unknown>;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  database?: DatabaseHealthCheck
): Promise<void> {
  app.get("/health/live", async () => ({ status: "ok" }));

  app.get("/health/ready", async (_request, reply) => {
    if (!database) {
      return reply.code(503).send({ status: "not_ready", reason: "database_unconfigured" });
    }

    try {
      await database.query("SELECT 1");
      return { status: "ok" };
    } catch (error) {
      app.log.warn({ err: error }, "Readiness check failed");
      return reply.code(503).send({ status: "not_ready" });
    }
  });
}
