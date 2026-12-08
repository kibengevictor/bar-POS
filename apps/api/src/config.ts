import { z } from 'zod';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(480),
  PIN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  CASH_DIFF_ALERT_UGX: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(2000),
  BACKUP_DIR: z.string().min(1).default('/var/backups/barpos'),
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  databaseUrl: string;
  sessionSecret: string;
  tokenTtlMinutes: number;
  pinMaxAttempts: number;
  corsOrigins: string[];
  logLevel: LogLevel;
  cashDiffAlertUgx: number;
  backupDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const value = parsed.data;
  return {
    nodeEnv: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    databaseUrl: value.DATABASE_URL,
    sessionSecret: value.SESSION_SECRET,
    tokenTtlMinutes: value.TOKEN_TTL_MINUTES,
    pinMaxAttempts: value.PIN_MAX_ATTEMPTS,
    corsOrigins: value.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
    logLevel: value.LOG_LEVEL,
    cashDiffAlertUgx: value.CASH_DIFF_ALERT_UGX,
    backupDir: value.BACKUP_DIR,
  };
}
