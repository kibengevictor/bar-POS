import './load-env.js';
import { runMigrations } from './migrations.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('DATABASE_URL is required to run migrations.');
  process.exitCode = 1;
} else {
  try {
    const status = await runMigrations(databaseUrl, {
      logger: (message) => console.log(message),
    });
    if (status.current) {
      console.log(`Migrations current (${status.applied.length} applied).`);
    } else {
      console.error('Migrations are not current after running.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
