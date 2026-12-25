/**
 * Turn a live position into a shareable dark-terminal PNG card + X/Telegram intent.
 * Pure client-side canvas via utils/shareCard.ts.
 */
import {
  buildTelegramShareUrl,
  buildXIntentUrl,
  canNativeSharePng,
  generateShareCardPng,
  type ShareCardPayload,
} from '@/utils/shareCard'
import { fmtPrice } from '@/utils/format'

export interface SharePos {
  displayCoin: string
  isLong: boolean
  leverage: number
  pnlUsd: number
  pnlPct: number
  entryPx: string | number
  markPx: string | number
}

export function buildPositionSharePayload(pos: SharePos, refUrl: string): ShareCardPayload {
  const up = pos.pnlPct >= 0
  const pct = `${up ? '+' : ''}${pos.pnlPct.toFixed(2)}%`
  const usd = `${up ? '+' : '-'}$${Math.abs(pos.pnlUsd).toFixed(2)}`
  const side = pos.isLong ? 'LONG' : 'SHORT'
  return {
    kind: 'position',
    kicker: `POSITION · ${pos.leverage}X ${side}`,
    title: `${pos.displayCoin} ${pos.leverage}x ${pos.isLong ? 'Long' : 'Short'}`,
    subtitle: '24/7 On-Chain Finance · US Stocks, Oil, Gold & Crypto',
    heroLabel: 'UNREALIZED ROE',
    heroValue: pct,
    heroTone: up ? 'up' : 'down',
    stats: [
      { label: 'PNL (USDC)', value: usd, tone: up ? 'up' : 'down' },
      { label: 'ENTRY PRICE', value: fmtPrice(pos.entryPx) },
      { label: 'MARK PRICE', value: fmtPrice(pos.markPx) },
      { label: 'LEVERAGE', value: `${pos.leverage}x ${side}`, tone: pos.isLong ? 'up' : 'down' },
    ],
    url: refUrl,
    displayUrl: refUrl.replace(/^https?:\/\//, ''),
    shareText: shareText(pos, refUrl),
  }
}

/** Draw the flex card on a canvas and return it as a PNG blob. */
export async function buildShareCard(pos: SharePos, refLink: string): Promise<Blob> {
  const fullUrl = refLink.startsWith('http') ? refLink : `https://${refLink}`
  return generateShareCardPng(buildPositionSharePayload(pos, fullUrl))
}

/** Build the X tweet text for a position (zero emojis). */
export function shareText(pos: SharePos, refLink: string): string {
  const up = pos.pnlPct >= 0
  const pct = `${up ? '+' : ''}${pos.pnlPct.toFixed(1)}%`
  const side = pos.isLong ? 'long' : 'short'
  return up
    ? `${pct} on ${pos.displayCoin} (${pos.leverage}x ${side}) on HyperCoco — 24/7 On-Chain Finance for US Stocks, Oil, Gold & Crypto: ${refLink}`
    : `${pos.displayCoin} ${pos.leverage}x ${side} on HyperCoco — 24/7 On-Chain Finance for US Stocks, Oil, Gold & Crypto: ${refLink}`
}

export function xIntentUrl(pos: SharePos, refLink: string): string {
  return buildXIntentUrl(shareText(pos, refLink))
}

export function telegramIntentUrl(pos: SharePos, refLink: string): string {
  return buildTelegramShareUrl(refLink, shareText(pos, refLink))
}

export function canShareImage(file: File): boolean {
  return canNativeSharePng(file)
}
