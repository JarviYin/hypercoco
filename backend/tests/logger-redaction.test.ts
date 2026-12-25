import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { LOGGER_REDACTION } from '../src/lib/logger.js';

describe('logger redaction contract', () => {
  it('removes provider, session, credential, and key material while preserving safe fields', () => {
    const output: string[] = [];
    const testLogger = pino(
      { level: 'info', redact: LOGGER_REDACTION },
      {
        write(message: string) {
          output.push(message);
        },
      },
    );

    testLogger.info({
      req: {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer test-authorization-secret',
          'x-openrouter-key': 'test-openrouter-secret',
          cookie: 'session=test-cookie-secret',
          'set-cookie': 'session=test-set-cookie-secret',
        },
      },
      credential: {
        provider: 'openrouter',
        encryptedKey: 'test-encrypted-key-secret',
        encryptedApiKey: 'test-encrypted-api-key-secret',
        apiKey: 'test-api-key-secret',
        resendApiKey: 'test-resend-api-key-secret',
        accessToken: 'test-access-token-secret',
        refreshToken: 'test-refresh-token-secret',
        password: 'test-password-secret',
        privateKey: 'test-private-key-secret',
        secret: 'test-generic-secret',
      },
    });

    expect(output).toHaveLength(1);
    const record = JSON.parse(output[0] ?? '{}') as {
      req: { method: string; headers: Record<string, string> };
      credential: Record<string, string>;
    };
    expect(record.req).toEqual({
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    expect(record.credential).toEqual({ provider: 'openrouter' });
    expect(output[0]).not.toContain('test-');
  });
});
