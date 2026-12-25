/**
 * 量化 Hyperliquid 下单数量与价格
 * @param sz 原始下单数量
 * @param px 原始价格
 * @param szDecimals 标的币的 szDecimals（来自 universe）
 * @param isSpot 是否是现货（默认 false = perp）
 */
export function quantizePxSz(
    sz: number,
    px: number,
    szDecimals: number,
    isSpot: boolean = false
  ): { sz: string; px: string } {
    // ---- 数量处理 ----
    // 保留 szDecimals 位小数，截断而不是四舍五入
    const factorSz = Math.pow(10, szDecimals);
    const quantSz = Math.floor(sz * factorSz) / factorSz;
  
    // ---- 价格处理 ----
    // 最大允许小数位数: perp=6-szDecimals, spot=8-szDecimals
    const maxDecimals = (isSpot ? 8 : 6) - szDecimals;
    let quantPx = px;
  
    // 截断到允许的小数位
    const factorPx = Math.pow(10, maxDecimals);
    quantPx = Math.floor(px * factorPx) / factorPx;
  
    // 检查有效数字: 价格最多 5 位有效数字 (整数不受限制)
    const intPart = Math.floor(quantPx).toString();
    if (intPart.length <= 5) {
      // 有效数字限制才生效
      const sigDigits = quantPx.toPrecision(5);
      quantPx = parseFloat(sigDigits);
    } else {
      quantPx = Number(intPart)
    }
  
    // 转成字符串，避免科学计数法
    return {
      sz: quantSz.toFixed(szDecimals),
      px: quantPx.toFixed(maxDecimals > 0 ? maxDecimals : 0),
    };
  }

/** Default 5% slippage room for `isMarket: true` TP/SL trigger orders (matches backend planner). */
export const TRIGGER_MARKET_SLIPPAGE = 0.05;

/**
 * Compute quantized `{ triggerPx, limitPx }` for a Hyperliquid `isMarket: true`
 * trigger order. Hyperliquid requires limit `p` to provide slippage room from
 * `triggerPx` in the closing direction (`isBuy === true` -> higher limit,
 * `isBuy === false` -> lower limit) so market triggers actually fill through gaps.
 */
export function buildTriggerMarketPrices(args: {
  triggerPrice: number;
  isBuy: boolean;
  szDecimals: number;
  slippage?: number;
  isSpot?: boolean;
}): { triggerPx: string; limitPx: string } {
  const slippage = args.slippage ?? TRIGGER_MARKET_SLIPPAGE;
  const rawLimit = args.isBuy
    ? args.triggerPrice * (1 + slippage)
    : args.triggerPrice * (1 - slippage);
  const maxDecimals = Math.max(0, (args.isSpot ? 8 : 6) - args.szDecimals);
  const { px: triggerPx } = quantizePxSz(
    1,
    args.triggerPrice,
    args.szDecimals,
    args.isSpot ?? false,
  );
  let { px: limitPx } = quantizePxSz(
    1,
    Math.max(0, rawLimit),
    args.szDecimals,
    args.isSpot ?? false,
  );
  if (!(Number(limitPx) > 0)) {
    const minTick = Math.pow(10, -maxDecimals);
    limitPx =
      args.triggerPrice > 0
        ? Math.min(args.triggerPrice, minTick).toFixed(maxDecimals)
        : triggerPx;
    if (!(Number(limitPx) > 0)) limitPx = triggerPx;
  }
  return { triggerPx, limitPx };
}

/**
 * Extract the first per-order error from a Hyperliquid cancel response envelope
 * (`{ response: { data: { statuses: ['success' | { error: string }] } } }`).
 */
export function extractCancelStatusError(res: unknown): string | null {
  const statuses = (
    res as { response?: { data?: { statuses?: Array<string | { error?: string }> } } } | null
  )?.response?.data?.statuses;
  if (!Array.isArray(statuses)) return null;
  for (const status of statuses) {
    if (
      status != null &&
      typeof status === 'object' &&
      typeof status.error === 'string' &&
      status.error.length > 0
    ) {
      return status.error;
    }
  }
  return null;
}

/**
 * Deduplicate Hyperliquid fills by unique `tid` (falling back to a composite key
 * when `tid` is absent), NOT `hash` (a single tx hash can carry multiple fills).
 */
export function fillIdentityKey(fill: {
  tid?: number;
  hash?: string;
  oid?: number | string;
  time?: number | string;
  coin?: string;
  sz?: string;
  px?: string;
  dir?: string;
}): string {
  if (typeof fill.tid === 'number' && Number.isFinite(fill.tid)) {
    return `tid:${fill.tid}`;
  }
  return [
    fill.hash ?? '',
    fill.oid ?? '',
    fill.time ?? '',
    fill.coin ?? '',
    fill.sz ?? '',
    fill.px ?? '',
    fill.dir ?? '',
  ].join(':');
}
  
  // ==== 使用示例 ====
  // ETH, perp, szDecimals = 4
//   console.log(quantizePxSz(0.0123456, 3500.12345, 4, false));
  // -> { sz: "0.0123", px: "3500.12" }
  
  // BTC, perp, szDecimals = 5
//   console.log(quantizePxSz(0.1234567, 48123.456, 5, false));
  // -> { sz: "0.12345", px: "48123.4" }
  