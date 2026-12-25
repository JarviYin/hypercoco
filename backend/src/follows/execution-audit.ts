export interface CopyFillAuditInput {
  px: string;
  size: string;
  fee: string;
  feeToken: string;
  closedPnl: string;
  time: number;
}

export interface CopyExecutionAudit {
  filledSizeCoin: number;
  fillPrice: number;
  filledNotionalUsd: number;
  feeUsd: number | null;
  slippageUsd: number | null;
  realizedPnlUsd: number;
  netPnlUsd: number | null;
  executedAt: Date;
}

/**
 * Aggregates exchange fills for one deterministic copy order. Positive
 * slippage means the follower received a worse price than the preview;
 * negative slippage means price improvement. Fees are reported only when the
 * exchange denominates every matched fill in USDC, so another token is never
 * mislabeled as USD.
 */
export function aggregateCopyExecution(args: {
  fills: CopyFillAuditInput[];
  expectedPrice: number | null;
  side: 'long' | 'short';
  triggerType: 'open' | 'close' | 'modify';
}): CopyExecutionAudit | null {
  const fills = args.fills.flatMap((fill) => {
    const size = Number(fill.size);
    const price = Number(fill.px);
    const fee = Number(fill.fee);
    const closedPnl = Number(fill.closedPnl);
    if (
      !Number.isFinite(size) ||
      size <= 0 ||
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(fill.time)
    ) {
      return [];
    }
    return [{ ...fill, size, price, fee, closedPnl }];
  });
  if (fills.length === 0) return null;

  const filledSizeCoin = fills.reduce((sum, fill) => sum + fill.size, 0);
  const filledNotionalUsd = fills.reduce((sum, fill) => sum + fill.size * fill.price, 0);
  const fillPrice = filledNotionalUsd / filledSizeCoin;
  const feesAreUsd = fills.every(
    (fill) => fill.feeToken.toUpperCase() === 'USDC' && Number.isFinite(fill.fee),
  );
  const feeUsd = feesAreUsd ? fills.reduce((sum, fill) => sum + Math.abs(fill.fee), 0) : null;
  const realizedPnlUsd = fills.reduce(
    (sum, fill) => sum + (Number.isFinite(fill.closedPnl) ? fill.closedPnl : 0),
    0,
  );
  const expectedPrice = args.expectedPrice;
  const orderIsBuy = args.triggerType === 'open' ? args.side === 'long' : args.side === 'short';
  const slippageUsd =
    expectedPrice != null && Number.isFinite(expectedPrice) && expectedPrice > 0
      ? (orderIsBuy ? fillPrice - expectedPrice : expectedPrice - fillPrice) * filledSizeCoin
      : null;

  return {
    filledSizeCoin,
    fillPrice,
    filledNotionalUsd,
    feeUsd,
    slippageUsd,
    realizedPnlUsd,
    netPnlUsd: feeUsd == null ? null : realizedPnlUsd - feeUsd,
    executedAt: new Date(Math.max(...fills.map((fill) => fill.time))),
  };
}
