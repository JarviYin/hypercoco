import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';

describe('api-key generation', () => {
  it('mints a prefixed, high-entropy key', () => {
    const { key, prefix } = generateApiKey();
    expect(key.startsWith('hc_live_')).toBe(true);
    // 32 random bytes base64url ≈ 43 chars + the 8-char tag.
    expect(key.length).toBeGreaterThan(45);
    expect(prefix).toBe(key.slice(0, 14));
    // The display prefix must not expose the whole secret.
    expect(prefix.length).toBeLessThan(key.length);
  });

  it('stores sha256(key), not the key itself', () => {
    const { key, tokenHash } = generateApiKey();
    expect(tokenHash).toBe(createHash('sha256').update(key).digest('hex'));
    expect(tokenHash).not.toContain(key);
    expect(hashApiKey(key)).toBe(tokenHash);
  });

  it('produces a unique key + hash each call', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.key).not.toBe(b.key);
    expect(a.tokenHash).not.toBe(b.tokenHash);
  });

  it('hashApiKey is deterministic and case-sensitive', () => {
    expect(hashApiKey('hc_live_abc')).toBe(hashApiKey('hc_live_abc'));
    expect(hashApiKey('hc_live_abc')).not.toBe(hashApiKey('hc_live_abC'));
  });
});
