import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { bootstrapPilot } from './bootstrap.js';

loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
loadEnv({ quiet: true });

function required(name: string): string {
  const value = process.env[name]?.trim() ?? '';
  if (value.length === 0) {
    throw new Error(`${name} is required to bootstrap the pilot business.`);
  }
  return value;
}

async function main(): Promise<void> {
  const databaseUrl = required('DATABASE_URL');
  const result = await bootstrapPilot({
    databaseUrl,
    business: {
      name: required('BOOTSTRAP_BUSINESS_NAME'),
      address: process.env.BOOTSTRAP_BUSINESS_ADDRESS ?? null,
      phone: process.env.BOOTSTRAP_BUSINESS_PHONE ?? null,
      tin: process.env.BOOTSTRAP_BUSINESS_TIN ?? null,
      timezone: process.env.BOOTSTRAP_BUSINESS_TIMEZONE ?? 'Africa/Kampala',
      receipt_header: process.env.BOOTSTRAP_RECEIPT_HEADER ?? null,
      receipt_footer: process.env.BOOTSTRAP_RECEIPT_FOOTER ?? null,
    },
    owner: {
      name: required('BOOTSTRAP_OWNER_NAME'),
      username: required('BOOTSTRAP_OWNER_USERNAME'),
      password: required('BOOTSTRAP_OWNER_PASSWORD'),
      ...(process.env.BOOTSTRAP_OWNER_PIN === undefined
        ? {}
        : { pin: process.env.BOOTSTRAP_OWNER_PIN }),
    },
    registerName: process.env.BOOTSTRAP_REGISTER_NAME ?? 'Main register',
  });
  console.log(
    JSON.stringify(
      {
        status: 'created',
        business_id: result.business_id,
        owner_id: result.owner_id,
        register_id: result.register_id,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
