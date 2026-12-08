import pino, { type Logger } from 'pino';
import type { Config } from './config.js';

export function createLogger(config: Config): Logger {
  return pino({
    level: config.logLevel,
    base: { service: 'barpos-api', env: config.nodeEnv },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'password',
        'pin',
        'token',
        'reference',
        '*.password',
        '*.pin',
        '*.token',
        '*.reference',
      ],
      censor: '[redacted]',
    },
  });
}
