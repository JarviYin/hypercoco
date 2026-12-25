import assert from 'node:assert/strict'
import test from 'node:test'
import { applyShell, PUBLIC_PAGES } from '../scripts/seo-shells.mjs'

const HOME = `<!doctype html>
<html><head>
<title>Home</title>
<meta name="description" content="home desc" />
<link rel="canonical" href="https://hypercoco.com/" />
<meta property="og:title" content="home og" />
<meta property="og:description" content="home og desc" />
<meta property="og:url" content="https://hypercoco.com/" />
<meta name="twitter:title" content="home tw" />
<meta name="twitter:description" content="home tw desc" />
</head><body><div id="app"></div></body></html>`

test('public shells cover the sitemap routes except home', () => {
  assert.deepEqual(
    PUBLIC_PAGES.map((p) => p.path),
    ['/trade', '/leaderboard', '/onboard', '/login'],
  )
  assert.equal(PUBLIC_PAGES.some((page) => page.path === '/competition' || page.path === '/referral'), false)
})

test('rewrites canonical, title, and a crawlable summary for one route', () => {
  const html = applyShell(HOME, PUBLIC_PAGES[0])
  assert.match(html, /<title>Hyperliquid markets — HyperCoco<\/title>/)
  assert.match(html, /<link rel="canonical" href="https:\/\/hypercoco\.com\/trade" \/>/)
  assert.match(html, /<meta name="robots" content="index,follow" \/>/)
  assert.match(html, /<h1>Hyperliquid markets — HyperCoco<\/h1>/)
  assert.doesNotMatch(html, /canonical" href="https:\/\/hypercoco\.com\/"/)
})
