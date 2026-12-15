import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { buildAgent } from './app.js';
import { loadConfig } from './config.js';
import { createPrinter, SerialPrinter } from './printer.js';

loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
loadEnv({ quiet: true });

async function main(): Promise<void> {
  const config = loadConfig();
  const printer = new SerialPrinter(createPrinter(config.printer));
  const app = buildAgent(config, printer, true);

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down print agent');
    await app.close();
  };
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await app.listen({ host: config.host, port: config.port });
  app.log.info(
    {
      host: config.host,
      port: config.port,
      printer: printer.description,
      configured: printer.configured,
    },
    'print agent listening',
  );
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      level: 'fatal',
      time: new Date().toISOString(),
      service: 'barpos-print-agent',
      msg: 'print agent failed to start',
      error: error instanceof Error ? error.message : String(error),
    })}\n`,
  );
  process.exitCode = 1;
});
