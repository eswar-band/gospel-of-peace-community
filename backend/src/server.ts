import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createDatabasePool } from "./db/pool.js";
import { createSesEmailDelivery } from "./auth/email-delivery.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const database = config.databaseUrl ? createDatabasePool(config) : undefined;
  const emailDelivery = config.awsRegion && config.authEmailFrom
    ? createSesEmailDelivery(config.awsRegion, config.authEmailFrom)
    : undefined;
  const app = await buildApp({
    config,
    database,
    tenantDatabase: database,
    authDatabase: database,
    authorizationDatabase: database,
    emailDelivery,
    emailOutboxEncryptionKey: config.emailOutboxEncryptionKey
  });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, "Shutting down API");
    try {
      await app.close();
      await database?.end();
      process.exit(0);
    } catch (error) {
      app.log.error({ err: error }, "Graceful shutdown failed");
      process.exit(1);
    }
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    app.log.error({ err: error }, "API startup failed");
    await database?.end();
    process.exit(1);
  }
}

void main();
