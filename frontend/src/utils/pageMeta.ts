/**
 * Per-route document title + description for crawlers and share cards.
 * index.html holds the default; this updates after each navigation.
 */

const SITE = (
  (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.trim() || 'https://hypercoco.com'
).replace(/\/+$/, '')

export function getPublicSiteUrl(): string {
  const fromEnv = (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.trim()
  if (fromEnv) return fromEnv.replace(/\/+$/, '')
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return SITE
}

export function getPublicSiteHost(): string {
  return getPublicSiteUrl().replace(/^https?:\/\//i, '')
}
const DEFAULT_TITLE = 'HyperCoco — On-Chain Finance: US Stocks, Oil, Gold & Crypto'
const DEFAULT_DESCRIPTION =
  '24/7 non-custodial On-Chain Finance on Hyperliquid. Copy AI-screened smart money and trade US stocks, oil, gold, and crypto.'

export interface PageMeta {
  title?: string
  description?: string
  /** When false, ask crawlers not to index (admin / wallet-private screens). */
  index?: boolean
}

/** Upsert a named <meta> or <link> tag on document.head. */
function setHeadTag(
  attr: 'name' | 'property' | 'rel',
  key: string,
  content: string,
  contentAttr: 'content' | 'href' = 'content',
): void {
  const selector = `head [${attr}="${key}"]`
  let el = document.querySelector(selector) as HTMLMetaElement | HTMLLinkElement | null
  if (!el) {
    el = document.createElement(contentAttr === 'href' ? 'link' : 'meta')
    el.setAttribute(attr, key)
    document.head.appendChild(el)
  }
  el.setAttribute(contentAttr, content)
}

/** Apply route meta to title, description, canonical, and robots. */
export function applyPageMeta(path: string, meta: PageMeta, symbol?: string): void {
  const title = symbol
    ? `${symbol.toUpperCase()} perps — HyperCoco`
    : (meta.title ?? DEFAULT_TITLE)
  const description = meta.description ?? DEFAULT_DESCRIPTION
  const canonical = `${SITE}${path === '/' ? '/' : path}`
  const index = meta.index !== false

  document.title = title
  setHeadTag('name', 'description', description)
  setHeadTag('property', 'og:title', title)
  setHeadTag('property', 'og:description', description)
  setHeadTag('property', 'og:url', canonical)
  setHeadTag('name', 'twitter:title', title)
  setHeadTag('name', 'twitter:description', description)
  setHeadTag('rel', 'canonical', canonical, 'href')
  setHeadTag('name', 'robots', index ? 'index,follow' : 'noindex,nofollow')
}
