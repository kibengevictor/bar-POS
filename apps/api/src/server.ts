import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { closeDb, createDb } from './db/index.js';
import { createLogger } from './logger.js';

loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
loadEnv({ quiet: true });

function fatal(message: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(
    `${JSON.stringify({
      level: 'fatal',
      time: new Date().toISOString(),
      service: 'barpos-api',
      msg: message,
      error: detail,
    })}\n`,
  );
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const context = createDb(config);
  const app = await buildApp({ config, logger, db: context });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    try {
      await app.close();
      await closeDb(context);
    } catch (error) {
      logger.error({ err: error }, 'shutdown failed');
      process.exitCode = 1;
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await app.listen({ host: config.host, port: config.port });
    logger.info({ host: config.host, port: config.port }, 'api listening');
  } catch (error) {
    logger.error({ err: error }, 'failed to start');
    await closeDb(context).catch(() => undefined);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  fatal('api failed to start', error);
  process.exitCode = 1;
});
