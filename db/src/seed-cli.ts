import './load-env.js';
import { runSeed } from './seed.js';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  console.error('DATABASE_URL is required to load demo seed data.');
  process.exitCode = 1;
} else {
  try {
    const files = await runSeed(databaseUrl, { logger: (message) => console.log(message) });
    console.log(`Demo seed current (${files.length} file(s) applied).`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
