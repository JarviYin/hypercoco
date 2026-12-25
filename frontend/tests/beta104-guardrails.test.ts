import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  aggregatePortfolioCopyPnl,
  applyBoutiqueFilter,
  estimateMaxLossPerTradeUsd,
  evaluateSlLeverageGuard,
  resolveDefaultAssetScope,
  resolveFollowCounts,
  shouldRecommendFixedMode,
  translateAutoPauseReason,
  translateFollowReason,
} from '../src/utils/copyGuardrails.ts'
import { buildRoiWindowBars, scoreWallet } from '../src/utils/smartMoneyAgent.ts'

test('applyBoutiqueFilter never silently falls back to non-boutique gamblers when 0 match', () => {
  const gamblers = [
    { address: '0x1', boutiqueEligible: false },
    { address: '0x2', boutiqueEligible: false },
  ]
  const mixed = [
    { address: '0x1', boutiqueEligible: false },
    { address: '0x3', boutiqueEligible: true },
  ]
  assert.deepEqual(applyBoutiqueFilter(gamblers, true), [])
  assert.equal(applyBoutiqueFilter(gamblers, false).length, 2)
  assert.deepEqual(
    applyBoutiqueFilter(mixed, true).map((t) => t.address),
    ['0x3'],
  )

  const marketSrc = readFileSync(new URL('../src/views/MarketDiscovery.vue', import.meta.url), 'utf8')
  assert.ok(!marketSrc.includes('elite.length > 0 ? elite : searched'), 'silent Boutique fallback must be removed')
})

test('evaluateSlLeverageGuard enforces SL * maxLeverage <= 0.70 without IEEE-754 boundary errors', () => {
  // Safe: 5% * 5x = 25% ROE
  const safe = evaluateSlLeverageGuard(5, 5)
  assert.equal(safe.marginRoeLossPct, 25)
  assert.equal(safe.exceedsLiquidationBuffer, false)
  assert.equal(safe.maxSafeStopLossPct, 14)

  // Exact boundary: 7% * 10x = 70% ROE (must pass!)
  const exact = evaluateSlLeverageGuard(7, 10)
  assert.equal(exact.marginRoeLossPct, 70)
  assert.equal(exact.exceedsLiquidationBuffer, false)
  assert.equal(exact.maxSafeStopLossPct, 7)

  // Unsafe: 5% * 20x = 100% ROE (> 70% cap -> blocked, max safe SL is 3.5%)
  const liqRisk = evaluateSlLeverageGuard(5, 20)
  assert.equal(liqRisk.marginRoeLossPct, 100)
  assert.equal(liqRisk.exceedsLiquidationBuffer, true)
  assert.equal(liqRisk.maxSafeStopLossPct, 3.5)

  // Unsafe: 15% * 5x = 75% ROE (> 70% cap -> blocked)
  const overCap = evaluateSlLeverageGuard(15, 5)
  assert.equal(overCap.exceedsLiquidationBuffer, true)
  assert.equal(overCap.maxSafeStopLossPct, 14)

  // Per-trade max loss USD math
  assert.equal(estimateMaxLossPerTradeUsd(100, 5), 5)
  assert.equal(estimateMaxLossPerTradeUsd(30, 10), 3)
  assert.equal(estimateMaxLossPerTradeUsd(0, 5), 0)
})

test('resolveDefaultAssetScope defaults to all unless trader exclusively trades HIP-3 RWA', () => {
  assert.equal(resolveDefaultAssetScope(null), 'all')
  assert.equal(resolveDefaultAssetScope({ isRwaSpecialist: false, rwaVolumeSharePct: 0 }), 'all')
  // Mixed RWA + Crypto trader -> 'all' so BTC/ETH/SOL signals are not silently skipped
  assert.equal(resolveDefaultAssetScope({ isRwaSpecialist: true, rwaVolumeSharePct: 65 }), 'all')
  // Pure HIP-3 RWA trader -> 'hip3_rwa'
  assert.equal(resolveDefaultAssetScope({ isRwaSpecialist: true, rwaVolumeSharePct: 98 }), 'hip3_rwa')
  // Live positions override: all xyz: -> 'hip3_rwa'; mixed -> 'all'
  assert.equal(
    resolveDefaultAssetScope(
      { isRwaSpecialist: false, rwaVolumeSharePct: 0 },
      [{ coin: 'xyz:NVDA' }, { coin: 'xyz:GOLD' }],
    ),
    'hip3_rwa',
  )
  assert.equal(
    resolveDefaultAssetScope(
      { isRwaSpecialist: true, rwaVolumeSharePct: 100 },
      [{ coin: 'xyz:NVDA' }, { coin: 'BTC' }],
    ),
    'all',
  )
})

test('shouldRecommendFixedMode triggers only in proportional mode when leadEquity / followerEquity > 50', () => {
  const whale = shouldRecommendFixedMode(7_080_000, 464, 'proportional')
  assert.equal(whale.recommend, true)
  assert.ok((whale.multiple ?? 0) > 15_000)

  assert.equal(shouldRecommendFixedMode(7_080_000, 464, 'fixed_notional').recommend, false)
  assert.equal(shouldRecommendFixedMode(50_000, 1_000, 'proportional').recommend, false)
  assert.equal(shouldRecommendFixedMode(51_000, 1_000, 'proportional').recommend, true)
})

test('translateFollowReason covers all 11 Beta 1.0.4 reason codes cleanly in both zh and en', () => {
  const requiredCodes = [
    'SCOPE_RWA_ONLY',
    'MAX_OPEN_POSITIONS_REACHED',
    'ENTRY_PRICE_DRIFT_EXCEEDED',
    'SL_COOLDOWN_ACTIVE',
    'DAILY_LOSS_LIMIT_REACHED',
    'LEAD_STYLE_DRIFT_PAUSED',
    'POSITION_OWNERSHIP_DRIFT',
    'STOP_LOSS_TRIGGERED',
    'SL_CLOSE_FAILED',
    'SL_SKIPPED_OWNERSHIP_DRIFT',
    'FOLLOW_PAUSED',
  ]
  for (const code of requiredCodes) {
    const zh = translateFollowReason({ reasonCode: code }, true)
    const en = translateFollowReason({ reasonCode: code }, false)
    assert.ok(zh && zh.length > 4, `missing zh translation for ${code}`)
    assert.ok(en && en.length > 4, `missing en translation for ${code}`)
    assert.ok(!zh.includes(code), `zh translation for ${code} must not dump raw code`)
    assert.ok(!en.includes(code), `en translation for ${code} must not dump raw code`)
    assert.notEqual(zh, en, `zh and en translations must differ for ${code}`)
  }

  // Auto-pause banner helper
  const apZh = translateAutoPauseReason('LEAD_STYLE_DRIFT_PAUSED', true)
  const apEn = translateAutoPauseReason('DAILY_LOSS_LIMIT_REACHED', false)
  assert.ok(apZh.includes('漂移'))
  assert.ok(apEn.toLowerCase().includes('daily loss'))
})

test('buildRoiWindowBars computes real proportional heights strictly from 24H / 7D / 30D fields', () => {
  const bars = buildRoiWindowBars({ roi24hPct: 2.5, roi7dPct: -10, roi30dPct: 20 })
  assert.equal(bars.length, 3)
  assert.deepEqual(
    bars.map((b) => [b.window, b.tone]),
    [
      ['24H', 'up'],
      ['7D', 'down'],
      ['30D', 'up'],
    ],
  )
  assert.equal(bars[2]!.heightPct, 100)
  assert.equal(bars[1]!.heightPct, 50)
  assert.ok(bars[0]!.heightPct >= 16 && bars[0]!.heightPct < bars[1]!.heightPct)

  // Missing and zero values stay honest (never invented)
  const sparse = buildRoiWindowBars({ roi24hPct: null, roi7dPct: 0, roi30dPct: -12 })
  assert.equal(sparse[0]!.tone, 'missing')
  assert.equal(sparse[0]!.heightPct, 0)
  assert.equal(sparse[1]!.tone, 'flat')
  assert.equal(sparse[1]!.heightPct, 0)
  assert.equal(sparse[2]!.tone, 'down')
  assert.equal(sparse[2]!.heightPct, 100)
})

test('flat trader with nullable effectiveLeverage is never granted LOW_LEVERAGE or Grade S', () => {
  const flatGambler = scoreWallet({
    address: '0x9999999999999999999999999999999999999999',
    source: 'hl-stats',
    cohort: 'whale',
    htRank: 10,
    walletAgeAt: '2025-01-01T00:00:00Z',
    perpEquity: '500000',
    openValue: '0',
    effectiveLeverage: null,
    singleTradeOutlier: 0.62,
    dataStaleHours: 36,
    bias: '0',
    pnlDay: '1000',
    pnlWeek: '5000',
    pnlMonth: '20000',
    pnlAllTime: '50000',
    pnlPercentAllTime: '10',
    volumeAllTime: '5000000',
    sharpeRatio: 6.0,
    maxDrawdown30d: 0.08,
    lastSyncedAt: '2026-12-17T00:00:00Z',
  })
  assert.equal(flatGambler.effectiveLeverage, null)
  assert.equal(flatGambler.singleTradeOutlier, 62)
  assert.equal(flatGambler.dataStaleHours, 36)
  assert.ok(!flatGambler.steadyHighlights.includes('LOW_LEVERAGE'))
  assert.notEqual(flatGambler.steadyGrade, 'S')
})

test('resolveFollowCounts uses lifetime server counts and aggregatePortfolioCopyPnl includes funding', () => {
  const mockFollow = {
    id: 'f1',
    notionalRatio: '0.5',
    maxLeverage: 5,
    stopLossPct: '0.05',
    enabled: true,
    state: 'active' as const,
    createdAt: '2026-12-04T00:00:00Z',
    stoppedAt: null,
    liveAuthorizedAt: '2026-12-04T00:00:00Z',
    liveAuthorizationVersion: 1,
    scopeType: null,
    scopeKey: null,
    scopeSymbols: null,
    scopeCatalogVersion: null,
    smartMoney: { address: '0xabc', cohort: null, perpEquity: '100000', pnlAllTime: '5000' },
    // Truncated 2-row slice vs server lifetime counts
    copyTrades: [
      { id: 't1', coin: 'BTC', side: 'long', triggerType: 'open', orderActionStatus: 'ok', copyOid: '1', filledSizeCoin: '0.01', errorMessage: null, triggeredAt: '2026-12-17T00:00:00Z', executedAt: '2026-12-17T00:00:01Z' },
      { id: 't2', coin: 'ETH', side: 'long', triggerType: 'open', orderActionStatus: 'skipped', copyOid: null, filledSizeCoin: null, errorMessage: null, triggeredAt: '2026-12-17T00:00:00Z', executedAt: null },
    ],
    counts: { ok: 37, skipped: 3873, failed: 2 },
    exposureUsd: 120,
    realizedPnlUsd: 10,
    unrealizedPnlUsd: 5,
    totalFeesUsd: 2.5,
    fundingUsd: 1.25,
    netPnlUsd: 13.75,
  }

  const lifetime = resolveFollowCounts(mockFollow)
  assert.deepEqual(lifetime, { ok: 37, skipped: 3873, failed: 2, total: 3912 })

  const fallback = resolveFollowCounts({ copyTrades: mockFollow.copyTrades, counts: null })
  assert.deepEqual(fallback, { ok: 1, skipped: 1, failed: 0, total: 2 })

  const agg = aggregatePortfolioCopyPnl([mockFollow])
  assert.equal(agg.netPnlUsd, 13.75)
  assert.equal(agg.fundingUsd, 1.25)
  assert.equal(agg.okCount, 37)
  assert.equal(agg.skippedCount, 3873)
  assert.equal(agg.activeFollowsCount, 1)
  assert.equal(agg.hasClosedOrLivePnl, true)

  const emptyAgg = aggregatePortfolioCopyPnl([])
  assert.equal(emptyAgg.netPnlUsd, 0)
  assert.equal(emptyAgg.hasClosedOrLivePnl, false)
})

test('Zero-fabrication static check: synthetic sparkline removed and sizingSim gated to proportional mode', () => {
  const agentSrc = readFileSync(new URL('../src/utils/smartMoneyAgent.ts', import.meta.url), 'utf8')
  const matrixSrc = readFileSync(new URL('../src/components/CopyWorkbench/AlphaMatrix.vue', import.meta.url), 'utf8')
  const drawerSrc = readFileSync(new URL('../src/components/CopyWorkbench/TraderInspectorDrawer.vue', import.meta.url), 'utf8')

  assert.ok(!agentSrc.includes('buildSparkline'), 'synthetic buildSparkline must be deleted')
  assert.ok(!agentSrc.includes('midMonth'), 'synthetic 5-point midMonth interpolation must be deleted')
  assert.ok(!matrixSrc.includes('sparklinePath'), 'AlphaMatrix must not render synthetic sparklinePath')
  assert.ok(matrixSrc.includes('roiWindowBars'), 'AlphaMatrix must render real roiWindowBars')
  assert.ok(drawerSrc.includes("if (sizingMode.value !== 'proportional') return null"), 'sizingSim must only run in proportional mode')
})
