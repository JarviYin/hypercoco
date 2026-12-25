import { getAccountSummary, getPositions } from '../hyperliquid/account.js';
import { kolBadge } from './kol-registry.js';
import {
  HL_MIN_NOTIONAL_USD,
  SIM_FEE_BPS,
  type SimPosition,
  simulateCopy,
} from './steady-alpha.js';

export interface SimPreviewInput {
  capitalUsd: number;
  ratioPct?: number;
  maxLeverage: number;
  stopLossPct?: number;
}

/**
 * Zero-wallet simulated copy: anchors on the lead's REAL live Hyperliquid
 * positions and sizes them with the same $10-minimum + fee model the live copy
 * engine uses. Nothing here is persisted and nothing can reach the exchange.
 */
export async function buildSimPreview(address: string, input: SimPreviewInput) {
  const lead = address.toLowerCase();
  const [positions, summary] = await Promise.all([
    getPositions(lead),
    getAccountSummary(lead, undefined, { lightweight: true }),
  ]);
  const leadEquityUsd = Number(summary.totalEquity);
  const simPositions: SimPosition[] = positions.map((p) => {
    const size = Math.abs(Number(p.size));
    const notional = Math.abs(Number(p.positionValue));
    return {
      coin: p.coin,
      side: p.side === 'long' ? 'LONG' : 'SHORT',
      leadNotionalUsd: notional,
      leadLeverage: p.leverage.value,
      markPx: size > 0 ? notional / size : Number(p.entryPx),
    };
  });
  simPositions.sort((a, b) => b.leadNotionalUsd - a.leadNotionalUsd);

  // Resolve the ratio: an explicit user value wins, otherwise use the smallest
  // ratio that lets every position clear the minimum (capped at 100%).
  const probe = simulateCopy({
    positions: simPositions,
    leadEquityUsd,
    capitalUsd: input.capitalUsd,
    ratio: 1,
    maxLeverage: input.maxLeverage,
  });
  const ratioPct = input.ratioPct ?? probe.recommendedRatioPct ?? 100;
  const result =
    input.ratioPct == null && ratioPct === 100
      ? probe
      : simulateCopy({
          positions: simPositions,
          leadEquityUsd,
          capitalUsd: input.capitalUsd,
          ratio: ratioPct / 100,
          maxLeverage: input.maxLeverage,
        });

  return {
    mode: 'SIM' as const,
    address: lead,
    kol: kolBadge(lead),
    capitalUsd: input.capitalUsd,
    ratioPct,
    ratioSource: input.ratioPct == null ? ('recommended' as const) : ('requested' as const),
    maxLeverage: input.maxLeverage,
    stopLossPct: input.stopLossPct ?? null,
    leadEquityUsd,
    positionCount: simPositions.length,
    minNotionalUsd: HL_MIN_NOTIONAL_USD,
    feeModelBps: SIM_FEE_BPS,
    futureChangesOnly: true,
    ...result,
    generatedAt: new Date().toISOString(),
  };
}
