import { Pool } from "pg";
import type { AppConfig } from "../config/env.js";

export function createDatabasePool(config: AppConfig): Pool {
  if (!config.databaseUrl) {
    throw new Error("DATABASE_URL must be configured before creating the database pool");
  }

  return new Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "gpc-api"
  });
}
