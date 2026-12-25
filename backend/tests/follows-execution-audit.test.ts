import { describe, expect, it } from 'vitest';
import { aggregateCopyExecution } from '../src/follows/execution-audit.js';

describe('copy execution audit', () => {
  it('weights partial fills and reports adverse buy slippage after fees', () => {
    const audit = aggregateCopyExecution({
      expectedPrice: 100,
      side: 'long',
      triggerType: 'open',
      fills: [
        { px: '100', size: '1', fee: '0.05', feeToken: 'USDC', closedPnl: '0', time: 1000 },
        { px: '102', size: '3', fee: '0.15', feeToken: 'USDC', closedPnl: '0', time: 2000 },
      ],
    });

    expect(audit).toMatchObject({
      filledSizeCoin: 4,
      fillPrice: 101.5,
      filledNotionalUsd: 406,
      feeUsd: 0.2,
      slippageUsd: 6,
      realizedPnlUsd: 0,
      netPnlUsd: -0.2,
    });
    expect(audit?.executedAt.getTime()).toBe(2000);
  });

  it('treats a lower sell fill as adverse when closing a long', () => {
    const audit = aggregateCopyExecution({
      expectedPrice: 100,
      side: 'long',
      triggerType: 'close',
      fills: [{ px: '99', size: '2', fee: '0.1', feeToken: 'USDC', closedPnl: '10', time: 1000 }],
    });

    expect(audit?.slippageUsd).toBe(2);
    expect(audit?.netPnlUsd).toBe(9.9);
  });

  it('does not label a non-USDC fee as dollars', () => {
    const audit = aggregateCopyExecution({
      expectedPrice: 100,
      side: 'short',
      triggerType: 'open',
      fills: [{ px: '100', size: '1', fee: '0.01', feeToken: 'HYPE', closedPnl: '0', time: 1000 }],
    });

    expect(audit?.feeUsd).toBeNull();
    expect(audit?.netPnlUsd).toBeNull();
  });
});
