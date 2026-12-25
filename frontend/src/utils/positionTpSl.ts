import type { AssetPosition, FrontendOrder } from '@nktkas/hyperliquid'

export interface PositionTpSlSummary {
  tpOrders: FrontendOrder[]
  slOrders: FrontendOrder[]
  allOrders: FrontendOrder[]
  tpPrice: string | null
  slPrice: string | null
  tpCount: number
  slCount: number
}

function normalizeTriggerPrice(raw: string | undefined | null): string | null {
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return null
  // Strip noisy trailing zeros while keeping clean readable precision
  return Number(n.toPrecision(6)).toString()
}

function classifyTriggerOrder(
  order: FrontendOrder,
  positionIsLong: boolean,
): 'tp' | 'sl' | null {
  if (!order.isTrigger) return null
  // Only match closing/reduce-only or explicit position TP/SL triggers
  if (!order.reduceOnly && !order.isPositionTpsl) return null

  // Ensure the trigger order actually closes this side (long closed by sell 'A', short closed by buy 'B')
  const closesLong = order.side === 'A'
  if (positionIsLong !== closesLong) return null

  const type = String(order.orderType || '').toLowerCase()
  if (type.includes('take profit')) return 'tp'
  if (type.includes('stop loss') || type.includes('stop market') || type.includes('stop limit')) {
    return 'sl'
  }

  // Fallback by triggerCondition direction relative to position side
  const cond = String(order.triggerCondition || '').toLowerCase()
  if (cond.includes('above')) return positionIsLong ? 'tp' : 'sl'
  if (cond.includes('below')) return positionIsLong ? 'sl' : 'tp'
  return null
}

/**
 * Match all open TP/SL trigger orders for a Hyperliquid position — including
 * both `positionTpsl` orders ("Take Profit Market" / "Stop Loss") and
 * standalone `reduceOnly` trigger orders ("Stop Market" / "Stop Limit")
 * placed by HyperCoco's copy-engine or planner.
 */
export function extractPositionTpSl(
  position: AssetPosition,
  openOrders: FrontendOrder[],
): PositionTpSlSummary {
  const coin = position.position.coin
  const isLong = Number(position.position.szi) > 0

  const tpOrders: FrontendOrder[] = []
  const slOrders: FrontendOrder[] = []

  for (const order of openOrders) {
    if (order.coin !== coin) continue
    const kind = classifyTriggerOrder(order, isLong)
    if (kind === 'tp') tpOrders.push(order)
    else if (kind === 'sl') slOrders.push(order)
  }

  // Pick nearest-to-trigger price as the headline trigger price when multiple legs exist:
  // - For Long: nearest SL is highest triggerPx; nearest TP is lowest triggerPx
  // - For Short: nearest SL is lowest triggerPx; nearest TP is highest triggerPx
  const sortNearest = (orders: FrontendOrder[], pickHighest: boolean) =>
    [...orders].sort((a, b) => {
      const pa = Number(a.triggerPx || a.limitPx || 0)
      const pb = Number(b.triggerPx || b.limitPx || 0)
      return pickHighest ? pb - pa : pa - pb
    })

  const sortedTp = sortNearest(tpOrders, !isLong)
  const sortedSl = sortNearest(slOrders, isLong)

  return {
    tpOrders: sortedTp,
    slOrders: sortedSl,
    allOrders: [...sortedTp, ...sortedSl],
    tpPrice: normalizeTriggerPrice(sortedTp[0]?.triggerPx || sortedTp[0]?.limitPx),
    slPrice: normalizeTriggerPrice(sortedSl[0]?.triggerPx || sortedSl[0]?.limitPx),
    tpCount: sortedTp.length,
    slCount: sortedSl.length,
  }
}
