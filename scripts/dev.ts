import { config as loadEnv } from 'dotenv';
import { spawn, spawnSync } from 'node:child_process';
import { Pool } from 'pg';

loadEnv({ quiet: true });

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://barpos:barpos_dev@localhost:5432/barpos';

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
    cwd: process.cwd(),
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

async function waitForDatabase(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 2000 });
  const deadline = Date.now() + 60_000;
  try {
    while (Date.now() < deadline) {
      try {
        await pool.query('select 1');
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    throw new Error(
      'Timed out waiting for PostgreSQL. Check DATABASE_URL and that the db service is healthy.',
    );
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  if (process.env.SKIP_DOCKER !== '1') {
    console.log('Starting PostgreSQL with Docker Compose...');
    const compose = spawnSync('docker', ['compose', 'up', '-d', 'db'], {
      stdio: 'inherit',
      env: process.env,
      cwd: process.cwd(),
    });
    if (compose.error !== undefined || compose.status !== 0) {
      console.error(
        'Could not start PostgreSQL with Docker Compose. Install Docker and the Compose plugin, ' +
          'or set SKIP_DOCKER=1 and point DATABASE_URL at a running PostgreSQL 16 instance.',
      );
      process.exit(1);
    }
  }

  console.log('Waiting for PostgreSQL...');
  await waitForDatabase(databaseUrl);

  console.log('Building workspace dependencies...');
  run('pnpm', ['build:deps']);

  console.log('Applying migrations...');
  run('pnpm', ['db:migrate']);

  if (process.env.SEED_DEMO === '1') {
    console.log('Loading demo seed data...');
    run('pnpm', ['db:seed']);
  }

  console.log('Starting the API and back office...');
  const children = [
    spawn('pnpm', ['--filter', '@barpos/api', 'dev'], {
      stdio: 'inherit',
      env: process.env,
      cwd: process.cwd(),
    }),
    spawn('pnpm', ['--filter', '@barpos/web', 'dev'], {
      stdio: 'inherit',
      env: process.env,
      cwd: process.cwd(),
    }),
  ];

  let stopping = false;
  const stop = (signal: NodeJS.Signals): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    for (const child of children) {
      child.kill(signal);
    }
  };

  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));

  for (const child of children) {
    child.on('exit', (code) => {
      if (!stopping) {
        process.exitCode = code ?? 0;
        stop('SIGTERM');
      }
    });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
