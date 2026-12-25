import { describe, expect, it } from 'vitest';
import { parseEnvBoolean } from '../src/lib/env-boolean.js';

describe('parseEnvBoolean', () => {
  it('keeps the string false false', () => {
    expect(parseEnvBoolean('false', true)).toBe(false);
    expect(parseEnvBoolean('0', true)).toBe(false);
  });

  it('accepts explicit true values', () => {
    expect(parseEnvBoolean('true', false)).toBe(true);
    expect(parseEnvBoolean('1', false)).toBe(true);
  });

  it('uses the fallback for missing or unknown values', () => {
    expect(parseEnvBoolean(undefined, false)).toBe(false);
    expect(parseEnvBoolean('unexpected', true)).toBe(true);
  });
});
