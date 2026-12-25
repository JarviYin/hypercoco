// Sector classification for the HIP-3 stock/commodity (xyz) dex, so the trade
// page can group "美股·大宗" by 板块. Curated explicit lists keep it accurate;
// anything not listed falls back to "其他股" (other equities) rather than being
// mis-bucketed. Keyed by the BARE ticker (no "xyz:" prefix).

export type StockSector = 'tech' | 'finance' | 'consumer' | 'index' | 'commodity' | 'forex'

const INDEX = new Set([
  'SP500', 'XYZ100', 'NIFTY', 'JP225', 'KR200', 'IBOV', 'VIX', 'DXY',
  'EWJ', 'EWT', 'EWY', 'EWZ', 'XLE', 'SMH', 'URNM', 'VOL',
])

const COMMODITY = new Set([
  'GOLD', 'SILVER', 'PLATINUM', 'PALLADIUM', 'COPPER', 'ALUMINIUM',
  'BRENTOIL', 'CL', 'NATGAS', 'TTF', 'URANIUM', 'CORN', 'WHEAT',
])

const FOREX = new Set(['JPY', 'EUR', 'GBP', 'KRW'])

const FINANCE = new Set([
  'COIN', 'HOOD', 'CRCL', 'MSTR', 'BX', 'GME', 'DKNG', 'QNT',
])

const TECH = new Set([
  'TSLA', 'NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'AMD', 'INTC',
  'MU', 'ORCL', 'PLTR', 'CRWV', 'ARM', 'ASML', 'AVGO', 'MRVL', 'DELL',
  'IBM', 'NOW', 'SNDK', 'WDC', 'KIOXIA', 'DRAM', 'H100', 'SKHX', 'SMSN',
  'TSM', 'NBIS', 'LITE', 'BB', 'CBRS', 'NOK', 'SOFTBANK', 'RKLB',
  'SPCX', 'MINIMAX',
])
// BABA / RIVN / HYUNDAI (e-commerce, EV makers) and USAR (rare-earth miner)
// fall through to "其他股" rather than being mislabeled tech.

/** Classify a coin name ("xyz:TSLA" or "TSLA") into a sector. */
export function sectorOf(coinName: string): StockSector {
  const t = (coinName.split(':').pop() ?? coinName).toUpperCase()
  if (INDEX.has(t)) return 'index'
  if (COMMODITY.has(t)) return 'commodity'
  if (FOREX.has(t)) return 'forex'
  if (FINANCE.has(t)) return 'finance'
  if (TECH.has(t)) return 'tech'
  return 'consumer' // 其他股（消费/医疗/未分类个股）
}

/** Sector tab order + i18n key suffix. 'all' is rendered first by the UI. */
export const STOCK_SECTORS: { key: StockSector; i18n: string }[] = [
  { key: 'tech', i18n: 'sectorTech' },
  { key: 'finance', i18n: 'sectorFinance' },
  { key: 'consumer', i18n: 'sectorConsumer' },
  { key: 'index', i18n: 'sectorIndex' },
  { key: 'commodity', i18n: 'sectorCommodity' },
  { key: 'forex', i18n: 'sectorForex' },
]
