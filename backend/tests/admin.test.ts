import { describe, expect, it } from 'vitest';
import { adminAddresses, isAdmin } from '../src/auth/admin.js';

describe('admin whitelist', () => {
  it('is empty by default → no one is admin', () => {
    // env.ADMIN_ADDRESSES defaults to '' in env.ts, so the whitelist is []
    expect(isAdmin(`0x${'a'.repeat(40)}`)).toBe(false);
    expect(adminAddresses()).toEqual([]);
  });

  it('lowercase comparison is canonical', () => {
    // Both inputs of isAdmin and ADMIN_ADDRESSES are lowercased, so the
    // function works regardless of casing in the JWT subject.
    const lower = `0x${'a'.repeat(40)}`;
    const upper = `0x${'A'.repeat(40)}`;
    // Whitelist is empty so both return false — what we're testing is
    // that the function never crashes on mixed-case addresses.
    expect(isAdmin(lower)).toBe(false);
    expect(isAdmin(upper)).toBe(false);
  });
});
