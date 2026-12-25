/**
 * Pure HTML5 Canvas 1200x675 PNG generator + X / Telegram share helpers
 * for HyperCoco On-Chain Finance (US Stocks, Oil, Gold & Crypto).
 */

export type ShareCardKind = 'promo' | 'trader' | 'position' | 'portfolio'
export type ShareTone = 'up' | 'down' | 'warn' | 'accent' | 'neutral'

export interface ShareCardStat {
  label: string
  value: string
  tone?: ShareTone
}

export interface ShareCardPayload {
  kind?: ShareCardKind
  kicker?: string
  title: string
  subtitle?: string
  heroLabel?: string
  heroValue?: string
  heroTone?: ShareTone
  stats?: ShareCardStat[]
  tags?: string[]
  url: string
  displayUrl?: string
  shareText?: string
}

const W = 1200
const H = 675

const TONE_HEX: Record<ShareTone, string> = {
  up: '#19c987',
  down: '#f0485e',
  warn: '#e5a93c',
  accent: '#50d2c1',
  neutral: '#edf4f4',
}

function loadLogo(): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = '/logo.png'
  })
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let out = text
  while (out.length > 3 && ctx.measureText(`${out}...`).width > maxWidth) {
    out = out.slice(0, -1)
  }
  return `${out}...`
}

/** Generate a crisp 1200x675 dark-terminal PNG card for X / Telegram sharing. */
export async function generateShareCardPng(payload: ShareCardPayload): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D unsupported')

  const UI_FONT = 'Inter, "PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif'
  const MONO_FONT = '"JetBrains Mono", ui-monospace, Menlo, Consolas, monospace'

  // Background canvas (#070a0d) + subtle 32px terminal grid
  ctx.fillStyle = '#070a0d'
  ctx.fillRect(0, 0, W, H)

  ctx.strokeStyle = 'rgba(26, 38, 46, 0.55)'
  ctx.lineWidth = 1
  for (let x = 0; x <= W; x += 40) {
    ctx.beginPath()
    ctx.moveTo(x + 0.5, 0)
    ctx.lineTo(x + 0.5, H)
    ctx.stroke()
  }
  for (let y = 0; y <= H; y += 40) {
    ctx.beginPath()
    ctx.moveTo(0, y + 0.5)
    ctx.lineTo(W, y + 0.5)
    ctx.stroke()
  }

  // Subtle accent glow in top-right
  const glowColor = payload.heroTone === 'down' ? '240, 72, 94' : '80, 210, 193'
  const glow = ctx.createRadialGradient(W - 140, 120, 0, W - 140, 120, 480)
  glow.addColorStop(0, `rgba(${glowColor}, 0.14)`)
  glow.addColorStop(1, `rgba(${glowColor}, 0)`)
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // Outer terminal frame
  const PAD = 36
  const FW = W - PAD * 2
  const FH = H - PAD * 2
  ctx.fillStyle = 'rgba(13, 19, 24, 0.92)'
  roundRect(ctx, PAD, PAD, FW, FH, 6)
  ctx.fill()
  ctx.strokeStyle = '#2a3c47'
  ctx.lineWidth = 1.5
  roundRect(ctx, PAD, PAD, FW, FH, 6)
  ctx.stroke()

  // Top header bar
  const LX = PAD + 42
  const RX = W - PAD - 42
  const TOP_Y = PAD + 42

  const logo = await loadLogo()
  if (logo) {
    ctx.drawImage(logo, LX, TOP_Y, 44, 44)
  }
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const brandX = LX + (logo ? 58 : 0)
  ctx.fillStyle = '#edf4f4'
  ctx.font = `700 28px ${UI_FONT}`
  ctx.fillText('HyperCoco', brandX, TOP_Y + 31)
  const brandW = ctx.measureText('HyperCoco').width

  ctx.fillStyle = '#607682'
  ctx.font = `500 16px ${MONO_FONT}`
  ctx.fillText('·', brandX + brandW + 14, TOP_Y + 30)
  const sepW = ctx.measureText('·').width

  ctx.fillStyle = '#8ea3ad'
  ctx.fillText('ON-CHAIN FINANCE · 24/7', brandX + brandW + 14 + sepW + 14, TOP_Y + 30)

  // Top-right kicker badge
  const kicker = (payload.kicker || 'US STOCKS · OIL · GOLD · CRYPTO').toUpperCase()
  ctx.font = `600 14px ${MONO_FONT}`
  const kw = ctx.measureText(kicker).width + 24
  ctx.fillStyle = 'rgba(80, 210, 193, 0.1)'
  roundRect(ctx, RX - kw, TOP_Y + 6, kw, 32, 4)
  ctx.fill()
  ctx.strokeStyle = 'rgba(80, 210, 193, 0.45)'
  ctx.lineWidth = 1
  roundRect(ctx, RX - kw, TOP_Y + 6, kw, 32, 4)
  ctx.stroke()
  ctx.fillStyle = '#50d2c1'
  ctx.fillText(kicker, RX - kw + 12, TOP_Y + 27)

  // Header divider
  ctx.fillStyle = '#1a262e'
  ctx.fillRect(LX, TOP_Y + 66, RX - LX, 1)

  // Main title + subtitle (auto-step font size down so titles up to ~32 chars fit cleanly)
  const BODY_Y = TOP_Y + 132
  ctx.fillStyle = '#edf4f4'
  const maxTitleW = payload.heroValue ? 650 : RX - LX
  let titleSize = 44
  ctx.font = `700 ${titleSize}px ${UI_FONT}`
  while (ctx.measureText(payload.title).width > maxTitleW && titleSize > 30) {
    titleSize -= 2
    ctx.font = `700 ${titleSize}px ${UI_FONT}`
  }
  ctx.fillText(fitText(ctx, payload.title, maxTitleW), LX, BODY_Y)

  if (payload.subtitle) {
    ctx.fillStyle = '#8ea3ad'
    ctx.font = `400 21px ${UI_FONT}`
    ctx.fillText(fitText(ctx, payload.subtitle, maxTitleW), LX, BODY_Y + 42)
  }

  // Hero metric on right (when present)
  if (payload.heroValue) {
    const heroColor = TONE_HEX[payload.heroTone ?? 'accent']
    ctx.textAlign = 'right'
    if (payload.heroLabel) {
      ctx.fillStyle = '#8ea3ad'
      ctx.font = `600 15px ${MONO_FONT}`
      ctx.fillText(payload.heroLabel.toUpperCase(), RX, BODY_Y - 28)
    }
    let heroSize = 72
    ctx.font = `700 ${heroSize}px ${MONO_FONT}`
    while (ctx.measureText(payload.heroValue).width > 380 && heroSize > 38) {
      heroSize -= 4
      ctx.font = `700 ${heroSize}px ${MONO_FONT}`
    }
    ctx.fillStyle = heroColor
    ctx.fillText(payload.heroValue, RX, BODY_Y + 34)
    ctx.textAlign = 'left'
  }

  // Optional asset tags row
  if (payload.tags?.length) {
    let tx = LX
    const ty = BODY_Y + 76
    ctx.font = `600 14px ${MONO_FONT}`
    for (const tag of payload.tags.slice(0, 6)) {
      const label = tag.toUpperCase()
      const tw = ctx.measureText(label).width + 20
      if (tx + tw > RX) break
      ctx.fillStyle = '#111a21'
      roundRect(ctx, tx, ty, tw, 28, 3)
      ctx.fill()
      ctx.strokeStyle = '#2a3c47'
      ctx.lineWidth = 1
      roundRect(ctx, tx, ty, tw, 28, 3)
      ctx.stroke()
      ctx.fillStyle = '#edf4f4'
      ctx.fillText(label, tx + 10, ty + 19)
      tx += tw + 10
    }
  }

  // Stats strip (up to 4 cells)
  const stats = (payload.stats ?? []).slice(0, 4)
  if (stats.length) {
    const SY = H - PAD - 196
    const SH = 104
    const GAP = 14
    const cellW = (RX - LX - GAP * (stats.length - 1)) / stats.length
    stats.forEach((st, i) => {
      const cx = LX + i * (cellW + GAP)
      ctx.fillStyle = '#070a0d'
      roundRect(ctx, cx, SY, cellW, SH, 4)
      ctx.fill()
      ctx.strokeStyle = '#1a262e'
      ctx.lineWidth = 1
      roundRect(ctx, cx, SY, cellW, SH, 4)
      ctx.stroke()

      ctx.fillStyle = '#607682'
      ctx.font = `500 14px ${MONO_FONT}`
      ctx.fillText(fitText(ctx, st.label.toUpperCase(), cellW - 32), cx + 18, SY + 34)

      ctx.fillStyle = TONE_HEX[st.tone ?? 'neutral']
      ctx.font = `700 28px ${MONO_FONT}`
      ctx.fillText(fitText(ctx, st.value, cellW - 32), cx + 18, SY + 78)
    })
  }

  // Footer strip
  const FY = H - PAD - 58
  ctx.fillStyle = '#1a262e'
  ctx.fillRect(LX, FY - 18, RX - LX, 1)

  ctx.fillStyle = '#50d2c1'
  ctx.beginPath()
  ctx.arc(LX + 5, FY + 8, 5, 0, Math.PI * 2)
  ctx.fill()

  const shortUrl = (payload.displayUrl || payload.url || 'hypercoco.com').replace(/^https?:\/\//, '')
  ctx.fillStyle = '#edf4f4'
  ctx.font = `600 18px ${MONO_FONT}`
  ctx.fillText(fitText(ctx, shortUrl, 640), LX + 20, FY + 14)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#607682'
  ctx.font = `500 14px ${MONO_FONT}`
  ctx.fillText('NON-CUSTODIAL · 0% PROFIT FEE · HYPERLIQUID', RX, FY + 13)
  ctx.textAlign = 'left'

  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'),
  )
}

export function buildXIntentUrl(text: string, url?: string): string {
  const params = new URLSearchParams()
  params.set('text', text)
  if (url) params.set('url', url)
  return `https://twitter.com/intent/tweet?${params.toString()}`
}

export function buildTelegramShareUrl(url: string, text: string): string {
  const params = new URLSearchParams()
  params.set('url', url)
  params.set('text', text)
  return `https://t.me/share/url?${params.toString()}`
}

export async function copyPngToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

export function downloadPngBlob(blob: Blob, filename = 'hypercoco-share.png'): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function canNativeSharePng(file: File): boolean {
  const nav = navigator as Navigator & {
    canShare?: (d: unknown) => boolean
    share?: (d: unknown) => Promise<void>
  }
  return typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })
}

export async function nativeSharePng(file: File, title?: string, text?: string): Promise<boolean> {
  try {
    if (!canNativeSharePng(file)) return false
    const nav = navigator as Navigator & { share: (d: unknown) => Promise<void> }
    await nav.share({ files: [file], title, text })
    return true
  } catch {
    return false
  }
}

export function openExternalAnchor(url: string): void {
  const a = document.createElement('a')
  a.href = url
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
