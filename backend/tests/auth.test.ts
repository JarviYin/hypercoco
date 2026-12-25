import { describe, expect, it } from 'vitest';
import { decryptAgentKey, encryptAgentKey } from '../src/lib/crypto.js';
import {
  HL_CHAIN,
  HL_SIGNATURE_CHAIN_ID,
  buildApproveAgentTypedData,
  buildApproveBuilderFeeTypedData,
} from '../src/onboarding/eip712.js';

describe('crypto.encryptAgentKey / decryptAgentKey', () => {
  it('round-trips a private-key-shaped hex string', () => {
    const plaintext = `0x${'ab'.repeat(32)}`;
    const blob = encryptAgentKey(plaintext);
    expect(blob).toMatch(/^v[12]:[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(decryptAgentKey(blob)).toBe(plaintext);
  });

  it('throws on malformed blob', () => {
    expect(() => decryptAgentKey('not-a-valid-blob')).toThrow(/Malformed/);
    expect(() => decryptAgentKey('v2:aa:bb:cc')).toThrow(/Malformed/);
  });

  it('two encryptions of the same input differ (random IV)', () => {
    const p = '0xdeadbeef';
    const a = encryptAgentKey(p);
    const b = encryptAgentKey(p);
    expect(a).not.toBe(b);
    expect(decryptAgentKey(a)).toBe(p);
    expect(decryptAgentKey(b)).toBe(p);
  });

  it('detects ciphertext tampering via GCM auth tag', () => {
    const blob = encryptAgentKey('0xfeedcafe');
    const parts = blob.split(':');
    // Deterministically flip the first hex digit of the ciphertext. (The old
    // `.replace('a','b')` was a no-op whenever the random ciphertext contained
    // no 'a', which made this test flaky.)
    const ct = parts[3] ?? '';
    const flipped = (ct[0] === '0' ? '1' : '0') + ct.slice(1);
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${flipped}`;
    expect(() => decryptAgentKey(tampered)).toThrow();
  });
});

describe('onboarding/eip712', () => {
  it('buildApproveAgentTypedData has correct domain + types', () => {
    const data = buildApproveAgentTypedData({
      agentAddress: `0x${'a'.repeat(40)}`,
      agentName: 'hypercoco-v1',
      nonce: 1700000000000,
    });
    expect(data.domain.name).toBe('HyperliquidSignTransaction');
    expect(data.domain.chainId).toBe(HL_SIGNATURE_CHAIN_ID);
    expect(data.primaryType).toBe('HyperliquidTransaction:ApproveAgent');
    expect(data.message.agentName).toBe('hypercoco-v1');
    expect(data.message.hyperliquidChain).toBe(HL_CHAIN);
    expect(data.message.nonce).toBe(1700000000000);
    expect(data.types['HyperliquidTransaction:ApproveAgent']).toHaveLength(4);
  });

  it('buildApproveBuilderFeeTypedData uses 0.1% max fee', () => {
    const data = buildApproveBuilderFeeTypedData({
      builderAddress: `0x${'b'.repeat(40)}`,
      maxFeeRate: '0.1%',
      nonce: 1700000000000,
    });
    expect(data.primaryType).toBe('HyperliquidTransaction:ApproveBuilderFee');
    expect(data.message.maxFeeRate).toBe('0.1%');
    expect(data.message.builder).toMatch(/^0x[a-fA-F0-9]{40}$/);
  });

  it('defaults nonce to Date.now() when not provided', () => {
    const before = Date.now();
    const data = buildApproveAgentTypedData({
      agentAddress: `0x${'a'.repeat(40)}`,
      agentName: 'test',
    });
    const after = Date.now();
    expect(data.message.nonce).toBeGreaterThanOrEqual(before);
    expect(data.message.nonce).toBeLessThanOrEqual(after);
  });
});
