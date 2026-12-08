import type { Config } from '../src/config.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    nodeEnv: 'test',
    host: '127.0.0.1',
    port: 0,
    databaseUrl:
      process.env.TEST_DATABASE_URL ??
      process.env.DATABASE_URL ??
      'postgresql://barpos:barpos_dev@127.0.0.1:1/barpos_unreachable',
    sessionSecret: 'test-session-secret-that-is-long-enough',
    tokenTtlMinutes: 60,
    pinMaxAttempts: 5,
    corsOrigins: ['http://localhost:5173'],
    logLevel: 'silent',
    cashDiffAlertUgx: 2000,
    backupDir: '/tmp/barpos-backups',
    ...overrides,
  };
}
