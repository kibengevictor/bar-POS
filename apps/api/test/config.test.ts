import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const validEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://barpos:barpos_dev@localhost:5432/barpos',
  SESSION_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('applies documented defaults', () => {
    const config = loadConfig(validEnv);

    expect(config.nodeEnv).toBe('test');
    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(3000);
    expect(config.tokenTtlMinutes).toBe(480);
    expect(config.pinMaxAttempts).toBe(5);
    expect(config.corsOrigins).toEqual(['http://localhost:5173']);
    expect(config.logLevel).toBe('info');
    expect(config.cashDiffAlertUgx).toBe(2000);
    expect(config.backupDir).toBe('/var/backups/barpos');
  });

  it('parses a comma-separated CORS origin list', () => {
    const config = loadConfig({
      ...validEnv,
      CORS_ORIGIN: 'https://pos.example.com, http://localhost:5173',
    });
    expect(config.corsOrigins).toEqual(['https://pos.example.com', 'http://localhost:5173']);
  });

  it('rejects a short session secret', () => {
    expect(() => loadConfig({ ...validEnv, SESSION_SECRET: 'too-short' })).toThrow(
      /SESSION_SECRET/,
    );
  });

  it('rejects a missing database URL', () => {
    expect(() => loadConfig({ ...validEnv, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('rejects an unknown log level', () => {
    expect(() => loadConfig({ ...validEnv, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });
});
