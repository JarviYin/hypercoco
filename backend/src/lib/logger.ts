import pino from 'pino';
import { env } from './env.js';

export const LOGGER_REDACTION = {
  paths: [
    'req.headers.authorization',
    "req.headers['x-openrouter-key']",
    'req.headers.cookie',
    "req.headers['set-cookie']",
    '*.privateKey',
    '*.password',
    '*.secret',
    '*.encryptedKey',
    '*.encryptedApiKey',
    '*.apiKey',
    '*.resendApiKey',
    '*.accessToken',
    '*.refreshToken',
  ],
  remove: true,
};

export const logger = pino({
  level: env.LOG_LEVEL,
  transport:
    env.NODE_ENV === 'development'
      ? {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'HH:MM:ss',
            ignore: 'pid,hostname',
          },
        }
      : undefined,
  redact: LOGGER_REDACTION,
});
