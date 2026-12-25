import { describe, expect, it } from 'vitest';
import {
  classifyRwaSector,
  computeRwaStats,
  evaluateRwaAlpha,
  isHip3RwaCoin,
  stripHip3Prefix,
} from '../src/leads/hip3-rwa.js';
import type { FillLike, LeadPositionMeta } from '../src/leads/steady-alpha.js';

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function fill(oid: number, time: number, coin: string, extra: Partial<FillLike> = {}): FillLike {
  return {
    coin,
    px: '150',
    size: '10',
    closedPnl: '0',
    direction: 'Open Long',
    time,
    oid,
    ...extra,
  };
}

describe('hip3-rwa classification', () => {
  it('detects xyz: prefix and strips it cleanly', () => {
    expect(isHip3RwaCoin('xyz:NVDA')).toBe(true);
    expect(isHip3RwaCoin('XYZ:gold')).toBe(true);
    expect(isHip3RwaCoin('BTC')).toBe(false);
    expect(stripHip3Prefix('xyz:NVDA')).toBe('NVDA');
    expect(stripHip3Prefix('XYZ:mstr')).toBe('MSTR');
  });

  it('classifies all 5 HIP-3 RWA sectors accurately', () => {
    expect(classifyRwaSector('xyz:NVDA')).toBe('ai_chips');
    expect(classifyRwaSector('xyz:TSLA')).toBe('mag7_tech');
    expect(classifyRwaSector('xyz:GOLD')).toBe('commodities');
    expect(classifyRwaSector('xyz:MSTR')).toBe('crypto_equities');
    expect(classifyRwaSector('xyz:XYZ100')).toBe('indices_macro');
    expect(classifyRwaSector('BTC')).toBeNull();
  });
});

describe('computeRwaStats & evaluateRwaAlpha', () => {
  it('isolates xyz:* fills and positions from crypto fills', () => {
    const fills: FillLike[] = [
      fill(1, NOW - 5 * DAY, 'xyz:NVDA', { px: '150', size: '100', direction: 'Open Long' }),
      fill(2, NOW - 5 * DAY + 120 * MIN, 'xyz:NVDA', {
        px: '165',
        size: '100',
        direction: 'Close Long',
        closedPnl: '1500',
      }),
      fill(3, NOW - 3 * DAY, 'xyz:GOLD', { px: '2600', size: '5', direction: 'Open Long' }),
      fill(4, NOW - 3 * DAY + 90 * MIN, 'xyz:GOLD', {
        px: '2650',
        size: '5',
        direction: 'Close Long',
        closedPnl: '250',
      }),
      // Small crypto trade
      fill(5, NOW - 2 * DAY, 'BTC', { px: '100000', size: '0.02', direction: 'Open Long' }),
    ];
    const positions: LeadPositionMeta[] = [
      {
        coin: 'xyz:MSTR',
        side: 'LONG',
        notionalUsd: 12_000,
        leverage: 3,
        entryPx: 380,
        markPx: 385,
      },
    ];
    const stats = computeRwaStats({ fills, positions, equityUsd: 20_000, now: NOW });
    expect(stats.rwaVolumeSharePct).toBeGreaterThan(95);
    expect(stats.rwaTrades30d).toBe(2);
    expect(stats.rwaPositionCount).toBe(1);
    expect(stats.rwaSimRoi30dPct).toBeGreaterThan(7);
    expect(stats.rwaTopCoins).toEqual(expect.arrayContaining(['NVDA', 'GOLD', 'MSTR']));
    expect(stats.rwaSectors).toEqual(
      expect.arrayContaining(['ai_chips', 'commodities', 'crypto_equities']),
    );

    const alpha = evaluateRwaAlpha({
      copyable: true,
      copyableAlphaScore: 84,
      ...stats,
      hasLeadProfile: true,
    });
    expect(alpha.isRwaSpecialist).toBe(true);
    expect(alpha.rwaAlphaScore).toBeGreaterThan(70);
  });

  it('demotes pure-crypto traders below RWA specialists', () => {
    const rwa = evaluateRwaAlpha({
      copyable: true,
      copyableAlphaScore: 75,
      rwaVolumeSharePct: 80,
      rwaSimRoi30dPct: 15,
      rwaTrades30d: 8,
      rwaPositionCount: 2,
    });
    const crypto = evaluateRwaAlpha({
      copyable: true,
      copyableAlphaScore: 90,
      rwaVolumeSharePct: 0,
      rwaSimRoi30dPct: null,
      rwaTrades30d: 0,
      rwaPositionCount: 0,
    });
    expect(rwa.isRwaSpecialist).toBe(true);
    expect(crypto.isRwaSpecialist).toBe(false);
    expect(rwa.rwaAlphaScore).toBeGreaterThan(crypto.rwaAlphaScore);
  });
});
