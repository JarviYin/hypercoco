import { describe, expect, it } from 'vitest';
import type { LeadPositionSnapshot, PositionChange } from '../src/follows/diff.js';
import {
  copyEventKey,
  copyPlanId,
  createLeadSnapshot,
  decodeLeadSnapshot,
} from '../src/follows/event-identity.js';

const btc: LeadPositionSnapshot = {
  coin: 'BTC',
  side: 'long',
  size: 0.1,
  notionalUsd: 10_000,
  leverage: 3,
};
const change: PositionChange = {
  coin: 'BTC',
  type: 'open',
  side: 'long',
  prevSize: 0,
  currSize: 0.1,
  notionalUsd: 10_000,
  leverage: 3,
};

describe('copy event identity', () => {
  it('decodes legacy position maps without treating them as a new event stream', () => {
    const decoded = decodeLeadSnapshot(JSON.stringify({ BTC: btc }));
    expect(decoded.observedAt).toBe(0);
    expect(decoded.revision).toMatch(/^legacy-/);
    expect(decoded.positions.BTC).toEqual(btc);
  });

  it('is deterministic across object key order and changes across revisions', () => {
    const base = {
      followId: 'follow-1',
      leadAddress: '0x1111111111111111111111111111111111111111',
      previousRevision: 'revision-a',
      currentPositions: { BTC: btc },
      change,
    };
    const first = copyEventKey(base);
    const second = copyEventKey({ ...base, currentPositions: { BTC: { ...btc } } });
    const nextRound = copyEventKey({ ...base, previousRevision: 'revision-b' });
    expect(first).toBe(second);
    expect(nextRound).not.toBe(first);
    expect(copyPlanId(first)).toBe(`copy-${first}`);
  });

  it('creates a timestamped revision envelope', () => {
    const snapshot = createLeadSnapshot({ BTC: btc }, 1234);
    expect(snapshot).toMatchObject({ version: 1, observedAt: 1234, positions: { BTC: btc } });
    expect(snapshot.revision).toBeTruthy();
  });
});
