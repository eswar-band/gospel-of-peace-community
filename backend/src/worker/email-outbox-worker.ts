import { randomUUID } from "node:crypto";
import { loadConfig } from "../config/env.js";
import { createDatabasePool } from "../db/pool.js";
import { createSesEmailDelivery } from "../auth/email-delivery.js";
import { processEmailOutboxBatch } from "../auth/email-outbox.js";

async function main(): Promise<void> {
  const config = loadConfig(process.env, { requireMfaEncryptionKey: false });
  if (!config.databaseUrl || !config.emailOutboxEncryptionKey || !config.awsRegion || !config.authEmailFrom) {
    throw new Error("Email worker requires DATABASE_URL, EMAIL_OUTBOX_ENCRYPTION_KEY, AWS_REGION and AUTH_EMAIL_FROM");
  }
  const database = createDatabasePool(config);
  const delivery = createSesEmailDelivery(config.awsRegion, config.authEmailFrom);
  const workerId = randomUUID();
  let stopping = false;
  const shutdown = (): void => { stopping = true; };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  try {
    while (!stopping) {
      const processed = await processEmailOutboxBatch(database, delivery, config.emailOutboxEncryptionKey, workerId, 10);
      if (processed === 0) await new Promise(resolve => setTimeout(resolve, 5000));
    }
  } finally {
    await database.end();
  }
}

void main().catch(error => {
  // Do not log provider response bodies or decrypted message payloads.
  process.stderr.write(`Email outbox worker stopped: ${error instanceof Error ? error.name : "WorkerError"}\n`);
  process.exitCode = 1;
});
