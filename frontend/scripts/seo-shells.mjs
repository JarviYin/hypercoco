/**
 * Write one HTML shell per public route so crawlers see a unique canonical,
 * title, and first paragraph. CloudFront rewrites /trade to /trade/index.html.
 * Keep titles and descriptions aligned with src/router/index.ts. Archived
 * routes intentionally never receive shells: the SPA applies noindex there.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const SITE = (process.env.VITE_PUBLIC_SITE_URL || 'https://hypercoco.com')
  .trim()
  .replace(/\/+$/, '')

/** Public pages listed in sitemap.xml. Home stays dist/index.html. */
export const PUBLIC_PAGES = [
  {
    path: '/trade',
    title: 'Hyperliquid markets — HyperCoco',
    description: 'Crypto and tokenized US-stock / RWA perps built on Hyperliquid.',
  },
  {
    path: '/leaderboard',
    title: 'Smart Money Copy Trading — HyperCoco',
    description: 'AI-screened Hyperliquid smart-money copy trading with live on-chain positions, PnL telemetry, and risk limits.',
  },
  {
    path: '/onboard',
    title: 'Authorize Hyperliquid Trading — HyperCoco',
    description: 'Approve the non-custodial trading agent on Hyperliquid. Withdrawals are protocol-forbidden.',
  },
  {
    path: '/login',
    title: 'Connect wallet — HyperCoco',
    description: 'Connect your wallet to copy smart money and trade Hyperliquid perpetuals.',
  },
]

function esc(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function replaceAttr(html, pattern, value) {
  if (!pattern.test(html)) throw new Error(`seo shell: missing ${pattern}`)
  return html.replace(pattern, `$1${esc(value)}$2`)
}

/** Swap the homepage shell's head tags and put a crawlable summary in #app. */
export function applyShell(html, page) {
  const canonical = `${SITE}${page.path}`
  let out = html
  out = out.replace(/<title>[^<]*<\/title>/, `<title>${esc(page.title)}</title>`)
  out = replaceAttr(out, /(<meta name="description" content=")[^"]*(")/, page.description)
  out = replaceAttr(out, /(<link rel="canonical" href=")[^"]*(")/, canonical)
  out = replaceAttr(out, /(<meta property="og:title" content=")[^"]*(")/, page.title)
  out = replaceAttr(out, /(<meta property="og:description" content=")[^"]*(")/, page.description)
  out = replaceAttr(out, /(<meta property="og:url" content=")[^"]*(")/, canonical)
  out = replaceAttr(out, /(<meta name="twitter:title" content=")[^"]*(")/, page.title)
  out = replaceAttr(out, /(<meta name="twitter:description" content=")[^"]*(")/, page.description)
  if (!out.includes('name="robots"')) {
    out = out.replace('</title>', '</title>\n    <meta name="robots" content="index,follow" />')
  }
  const summary = `<main><h1>${esc(page.title)}</h1><p>${esc(page.description)}</p></main>`
  if (!out.includes('<div id="app"></div>')) throw new Error('seo shell: #app placeholder missing')
  out = out.replace('<div id="app"></div>', `<div id="app">${summary}</div>`)
  return out
}

function main() {
  const root = join(import.meta.dirname, '..')
  const dist = join(root, 'dist')
  const html = readFileSync(join(dist, 'index.html'), 'utf8')
  for (const page of PUBLIC_PAGES) {
    const file = join(dist, page.path.slice(1), 'index.html')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, applyShell(html, page))
  }
}

if (process.argv[1] && process.argv[1].endsWith('seo-shells.mjs')) main()
