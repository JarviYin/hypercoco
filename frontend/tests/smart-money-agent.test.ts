import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeDeskTelemetry,
  filterAndSortTraders,
  formatCompactUsd,
  normalizeDdPct,
  scoreWallet,
} from '../src/utils/smartMoneyAgent.ts'

const NOW = Date.parse('2026-12-03T00:00:00Z')

const steadyWhale = {
  address: '0x1111111111111111111111111111111111111111',
  source: 'hypertracker',
  cohort: 'money_printer',
  htRank: 5,
  walletAgeAt: '2025-01-01T00:00:00Z',
  perpEquity: '5000000',
  openValue: '10000000',
  bias: '1.2',
  pnlDay: '120000',
  pnlWeek: '450000',
  pnlMonth: '1800000',
  pnlAllTime: '9200000',
  pnlPercentAllTime: '184.5',
  volumeAllTime: '220000000',
  lastSyncedAt: '2026-12-02T23:55:00Z',
}

const riskyShort = {
  address: '0x2222222222222222222222222222222222222222',
  source: 'hypertracker',
  cohort: 'whale',
  htRank: 40,
  walletAgeAt: '2026-11-28T00:00:00Z',
  perpEquity: '200000',
  openValue: '2400000',
  bias: '-4.1',
  pnlDay: '15000',
  pnlWeek: '-90000',
  pnlMonth: '-120000',
  pnlAllTime: '50000',
  pnlPercentAllTime: '12',
  volumeAllTime: '18000000',
  lastSyncedAt: '2026-12-02T23:55:00Z',
}

test('scoreWallet ranks steady multi-timeframe smart money high with LOW risk', () => {
  const scored = scoreWallet(steadyWhale, NOW)
  assert.ok(scored.agentScore >= 80, `expected >= 80, got ${scored.agentScore}`)
  assert.equal(scored.riskTier, 'LOW')
  assert.equal(scored.multiTfStreak, true)
  assert.equal(scored.effectiveLeverage, 2)
  assert.equal(scored.biasDirection, 'long')
  assert.equal(scored.roiWindowBars.length, 3)
  assert.deepEqual(scored.roiWindowBars.map((b) => b.window), ['24H', '7D', '30D'])
  assert.ok(scored.roiWindowBars.every((b) => b.tone === 'up' && b.heightPct >= 16))
  assert.equal('sparklinePath' in scored, false)
})

test('scoreWallet flags high-leverage negative-month wallets as HIGH risk', () => {
  const scored = scoreWallet(riskyShort, NOW)
  assert.equal(scored.riskTier, 'HIGH')
  assert.equal(scored.biasDirection, 'short')
  assert.equal(scored.effectiveLeverage, 12)
  assert.ok(scored.agentScore < scoreWallet(steadyWhale, NOW).agentScore)
})

test('filterAndSortTraders filters by AI presets, direction, and search query', () => {
  const list = [scoreWallet(steadyWhale, NOW), scoreWallet(riskyShort, NOW)]
  assert.equal(filterAndSortTraders(list, { preset: 'ai_pick', sortBy: 'agentScore' }).length, 1)
  assert.equal(filterAndSortTraders(list, { preset: 'steady', sortBy: 'agentScore' }).length, 1)
  assert.equal(filterAndSortTraders(list, { preset: 'short', sortBy: 'agentScore' }).length, 1)
  assert.equal(filterAndSortTraders(list, { preset: 'all', sortBy: 'agentScore', search: '0x2222' }).length, 1)
  const byVol = filterAndSortTraders(list, { preset: 'all', sortBy: 'volumeAllTime', sortDir: 'desc' })
  assert.equal(byVol[0].address, steadyWhale.address)
})

test('computeDeskTelemetry aggregates equity, exposure, and sentiment accurately', () => {
  const list = [scoreWallet(steadyWhale, NOW), scoreWallet(riskyShort, NOW)]
  const stats = computeDeskTelemetry(list)
  assert.equal(stats.totalCount, 2)
  assert.equal(stats.aiQualifiedCount, 1)
  assert.equal(stats.totalEquityUsd, 5_200_000)
  assert.equal(stats.totalOpenValueUsd, 12_400_000)
  assert.equal(stats.combinedPnlDayUsd, 135_000)
  assert.equal(stats.longBiasSharePct, 50)
  assert.equal(formatCompactUsd(1_800_000, true), '+$1.80M')
})

test('steadyAlpha demotes institutional MMs and idle $0-equity whales, promotes active concentrated KOLs', () => {
  const base = { ...steadyWhale, perpEquity: '1000000', openValue: '2000000', lastActiveAt: '2026-12-02T20:00:00Z', tradesPerDay: 4, positionCount: 3, sharpeRatio: 2.5 }
  const active = scoreWallet({ ...base, address: '0x8e096995c3e4a3f0bc5b3ea1cba94de2aa4d70c9' }, NOW)
  const mm = scoreWallet({ ...base, address: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00', positionCount: 86, tradesPerDay: 400 }, NOW)
  const idle = scoreWallet({ ...base, address: '0x3333333333333333333333333333333333333333', perpEquity: '0', openValue: '0', pnlDay: '0', pnlWeek: '0', lastActiveAt: '2026-10-01T00:00:00Z' }, NOW)
  assert.equal(active.kol?.name, '憨巴小龙')
  assert.deepEqual(active.flags, [])
  assert.ok(mm.flags.includes('HFT_MM'))
  assert.ok(idle.flags.includes('IDLE'))
  assert.ok(active.steadyAlphaScore > mm.steadyAlphaScore + 20)
  assert.ok(active.steadyAlphaScore > idle.steadyAlphaScore + 20)
  const list = [mm, idle, active]
  const ranked = filterAndSortTraders(list, { preset: 'all', sortBy: 'steadyAlphaScore' })
  assert.equal(ranked[0].address, active.address)
  assert.deepEqual(filterAndSortTraders(list, { preset: 'steady_alpha', sortBy: 'steadyAlphaScore' }).map((t) => t.address), [active.address])
  assert.equal(filterAndSortTraders(list, { preset: 'kol', sortBy: 'steadyAlphaScore' }).length, 2)
})

test('backend steadyAlphaScore wins over the client fallback', () => {
  assert.equal(scoreWallet({ ...steadyWhale, steadyAlphaScore: '71.4' }, NOW).steadyAlphaScore, 71)
})

test('copyable_alpha preset filters out HFT MMs, dormant/small wallets, and high-lev degens', () => {
  const good = scoreWallet({
    ...steadyWhale,
    address: '0x8e096995c3e4a3f0bc5b3ea1cba94de2aa4d70c9',
    perpEquity: '500000',
    openValue: '1000000',
    positionCount: 3,
    tradesPerDay: 4,
    avgHoldMinutes: 180,
    maxDrawdown30d: 12,
    lastActiveAt: '2026-12-02T22:00:00Z',
  }, NOW)
  const mm = scoreWallet({
    ...steadyWhale,
    address: '0xecb63caa47c7c4e77f60f1ce858cf28dc2b82b00',
    positionCount: 42,
    tradesPerDay: 120,
  }, NOW)
  const scalper = scoreWallet({
    ...steadyWhale,
    address: '0x4444444444444444444444444444444444444444',
    avgHoldMinutes: 5,
  }, NOW)
  assert.equal(good.copyable, true)
  assert.equal(mm.copyable, false)
  assert.ok(mm.excludeReasons.includes('HFT_MM_BOT'))
  assert.equal(scalper.copyable, false)
  assert.ok(scalper.excludeReasons.includes('LATENCY_SCALPER'))
  const filtered = filterAndSortTraders([mm, scalper, good], { preset: 'copyable_alpha', sortBy: 'copyableAlphaScore' })
  assert.deepEqual(filtered.map((t) => t.address), [good.address])
  assert.equal(normalizeDdPct(0.065), 6.5)
  assert.equal(normalizeDdPct(12), 12)
  assert.equal(scoreWallet({ ...steadyWhale, maxDrawdown30d: '0.065' }, NOW).maxDrawdown30d, 6.5)
})

test('v3.0 RWA specialist & verified_leads filter/search work deterministically', () => {
  const rwaLead = scoreWallet({
    ...steadyWhale,
    address: '0x5555555555555555555555555555555555555555',
    isRwaSpecialist: true,
    rwaAlphaScore: '88',
    rwaVolumeSharePct: '74.5',
    rwaTopCoins: ['xyz:NVDA', 'xyz:TSLA', 'xyz:GOLD'],
    leadProfile: {
      address: '0x5555555555555555555555555555555555555555',
      displayName: 'ChipAlpha',
      bio: '24/7 NVDA & TSM swing',
      primarySector: 'ai_chips',
    },
  }, NOW)
  const cryptoOnly = scoreWallet({
    ...steadyWhale,
    address: '0x6666666666666666666666666666666666666666',
    isRwaSpecialist: false,
    rwaAlphaScore: '52',
    rwaVolumeSharePct: '0',
    rwaTopCoins: [],
    leadProfile: null,
  }, NOW)
  assert.equal(rwaLead.isRwaSpecialist, true)
  assert.equal(rwaLead.rwaAlphaScore, 88)
  assert.equal(rwaLead.rwaVolumeSharePct, 74.5)
  assert.equal(filterAndSortTraders([cryptoOnly, rwaLead], { preset: 'verified_leads', sortBy: 'rwaAlphaScore' }).length, 1)
  assert.equal(filterAndSortTraders([cryptoOnly, rwaLead], { preset: 'rwa_alpha', sortBy: 'rwaAlphaScore', search: 'NVDA' }).length, 1)
  assert.equal(filterAndSortTraders([cryptoOnly, rwaLead], { preset: 'rwa_alpha', sortBy: 'rwaAlphaScore', search: 'ChipAlpha' }).length, 1)
})
