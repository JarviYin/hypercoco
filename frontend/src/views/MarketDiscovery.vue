<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import useAuth from '@/hooks/useAuth'
import useFollows from '@/hooks/useFollows'
import useI18n from '@/hooks/useI18n'
import useLeaderboard, { type LeaderboardMode, type RwaSector } from '@/hooks/useLeaderboard'
import { useFavorites } from '@/composables/useFavorites'
import { useTraderNotes } from '@/composables/useTraderNotes'
import AlphaMatrix from '@/components/CopyWorkbench/AlphaMatrix.vue'
import KolPositionsBoard from '@/components/CopyWorkbench/KolPositionsBoard.vue'
import LeadTraderApplyModal from '@/components/CopyWorkbench/LeadTraderApplyModal.vue'
import LiveFollowTable from '@/components/CopyWorkbench/LiveFollowTable.vue'
import TelemetryStrip from '@/components/CopyWorkbench/TelemetryStrip.vue'
import TraderInspectorDrawer from '@/components/CopyWorkbench/TraderInspectorDrawer.vue'
import TraderNoteModal from '@/components/CopyWorkbench/TraderNoteModal.vue'
import ShareCardModal from '@/components/ShareCardModal.vue'
import type { ShareCardPayload } from '@/utils/shareCard'
import { getPublicSiteHost, getPublicSiteUrl } from '@/utils/pageMeta'
import {
  type AgentPreset, type ScoredTrader, type TraderSortKey,
  computeDeskTelemetry, filterAndSortTraders, formatCompactUsd, formatSignedPct, scoreWallet,
} from '@/utils/smartMoneyAgent'
import { applyBoutiqueFilter } from '@/utils/copyGuardrails'

type HubTab = 'smart' | 'kol' | 'favorites' | 'follows'
type DrawerMode = 'copy' | 'positions'

const route = useRoute()
const router = useRouter()
const { locale } = useI18n()
const { isAuthenticated } = useAuth()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const {
  wallets, excludedCount, gamblersExcludedCount, kols,
  loading: lbLoading, error: lbError, dataLastSyncedAt,
  fetchLeaderboard, fetchKolPositions,
} = useLeaderboard()
const { follows, fetchFollows } = useFollows()
const { favorites, favoriteCount, toggleFavorite, loadFavorites } = useFavorites()
const { getTraderNote, getTraderAlias, loadTraderNotes } = useTraderNotes()

const noteModal = ref<{ open: boolean; address: string | null; defaultLabel: string }>({ open: false, address: null, defaultLabel: '' })
const openNoteModal = (address: string, defaultLabel = '') => { noteModal.value = { open: true, address, defaultLabel } }

const activeTab = ref<HubTab>('smart')
const boutiqueMode = ref(true)
const lbMode = ref<LeaderboardMode>('rwa_alpha')
const rwaSector = ref<RwaSector>('all')
const preset = ref<AgentPreset>('rwa_alpha')
const sortBy = ref<TraderSortKey>('rwaAlphaScore')
const sortDir = ref<'desc' | 'asc'>('desc')
const searchQuery = ref('')
const applyModalOpen = ref(false)
const shareModalOpen = ref(false)
const sharePayload = ref<ShareCardPayload | null>(null)
const drawer = ref({ open: false, mode: 'copy' as DrawerMode, trader: null as ScoredTrader | null, initial: {} as { ratio?: number; lev?: number; sl?: number } })
const handledKey = ref<string | null>(null)
let refreshTimer: ReturnType<typeof setInterval> | null = null

const lbQuery = computed(() => ({
  limit: 100,
  curated: true,
  boutique: boutiqueMode.value,
  mode: lbMode.value,
  sector: rwaSector.value,
  orderBy: (lbMode.value === 'rwa_alpha' ? 'rwaAlpha' : 'copyableAlpha') as 'rwaAlpha' | 'copyableAlpha',
}))

function setBoutiqueMode(next: boolean) {
  if (boutiqueMode.value === next) return
  boutiqueMode.value = next
  void fetchLeaderboard(lbQuery.value)
}

interface SectorTab { key: string; mode: LeaderboardMode; sector: RwaSector; preset: AgentPreset; zh: string; en: string }
const rwaSectorTabs: SectorTab[] = [
  { key: 'rwa_all', mode: 'rwa_alpha', sector: 'all', preset: 'rwa_alpha', zh: '美股 · 原油 · 黄金', en: 'US STOCKS & OIL' },
  { key: 'ai_chips', mode: 'rwa_alpha', sector: 'ai_chips', preset: 'rwa_alpha', zh: 'AI 算力芯片', en: 'AI & CHIPS' },
  { key: 'mag7_tech', mode: 'rwa_alpha', sector: 'mag7_tech', preset: 'rwa_alpha', zh: '科技七巨头', en: 'MAG7 & TECH' },
  { key: 'commodities', mode: 'rwa_alpha', sector: 'commodities', preset: 'rwa_alpha', zh: '黄金原油', en: 'GOLD & OIL' },
  { key: 'crypto_equities', mode: 'rwa_alpha', sector: 'crypto_equities', preset: 'rwa_alpha', zh: '加密美股', en: 'CRYPTO STOCKS' },
  { key: 'verified_leads', mode: 'verified_leads', sector: 'all', preset: 'verified_leads', zh: '认证带单员', en: 'VERIFIED LEADS' },
  { key: 'crypto', mode: 'copyable_alpha', sector: 'crypto', preset: 'copyable_alpha', zh: '加密资产', en: 'CRYPTO' },
]
const activeSectorKey = ref('rwa_all')

function selectSectorTab(tab: SectorTab) {
  activeSectorKey.value = tab.key
  lbMode.value = tab.mode
  rwaSector.value = tab.sector
  preset.value = tab.preset
  void fetchLeaderboard(lbQuery.value)
}

const scoredTraders = computed(() => wallets.value.map((w) => scoreWallet(w)))
const telemetry = computed(() => computeDeskTelemetry(scoredTraders.value))
const searchedTraders = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const base = filterAndSortTraders(scoredTraders.value, { preset: preset.value, sortBy: sortBy.value, sortDir: sortDir.value, search: q ? '' : searchQuery.value })
  return q
    ? base.filter((t) => {
        const noteEntry = getTraderNote(t.address)
        return [t.address, t.shortAddress, t.cohortLabel, t.kol?.name, t.leadProfile?.displayName, noteEntry?.alias, noteEntry?.note]
          .filter(Boolean).join(' ').toLowerCase().includes(q)
      })
    : base
})
const displayedTraders = computed(() => applyBoutiqueFilter(searchedTraders.value, boutiqueMode.value))

const favoriteTraders = computed<ScoredTrader[]>(() => {
  const byAddr = new Map<string, ScoredTrader>()
  for (const t of scoredTraders.value) byAddr.set(t.address.toLowerCase(), t)
  for (const k of kols.value) {
    const addr = k.address.toLowerCase()
    if (!byAddr.has(addr)) {
      byAddr.set(addr, scoreWallet({
        address: k.address, source: 'kol_live', cohort: null, htRank: null, walletAgeAt: null,
        perpEquity: String(k.equityUsd ?? 0), openValue: String(k.totalExposureUsd ?? 0), bias: null,
        pnlDay: null, pnlWeek: k.pnl7d != null ? String(k.pnl7d) : null, pnlMonth: k.pnl30d != null ? String(k.pnl30d) : null,
        pnlAllTime: null, pnlPercentAllTime: null, volumeAllTime: null, lastSyncedAt: new Date().toISOString(),
        kolName: k.displayName, kolHandle: k.handle, kol: { riskTier: k.riskTier, style: k.style },
      }))
    }
  }
  return favorites.value.map((addr) => byAddr.get(addr.toLowerCase()) ?? fallbackTrader(addr))
})

const activeFollows = computed(() => follows.value.filter((f) => f.enabled && f.state !== 'stopped'))
const copiedAddresses = computed(() => new Set(activeFollows.value.map((f) => f.smartMoney.address.toLowerCase())))

const presets = computed(() => [
  { key: 'rwa_alpha' as const, label: isZh.value ? '美股 · 大宗 α' : 'STOCKS & OIL α' },
  { key: 'verified_leads' as const, label: isZh.value ? '认证带单员' : 'VERIFIED LEADS' },
  { key: 'copyable_alpha' as const, label: isZh.value ? '纯净可跟单 α' : 'COPYABLE α' },
  { key: 'steady_alpha' as const, label: isZh.value ? '稳健活跃 α' : 'STEADY α' },
  { key: 'kol' as const, label: 'KOL' },
  { key: 'ai_pick' as const, label: isZh.value ? 'AI 精选' : 'AI PICK' },
  { key: 'steady' as const, label: isZh.value ? '低风险' : 'LOW RISK' },
  { key: 'momentum' as const, label: isZh.value ? '多周期连胜' : '3TF+' },
  { key: 'whale' as const, label: isZh.value ? '巨鲸 $1M+' : 'WHALES' },
  { key: 'long' as const, label: isZh.value ? '偏多' : 'LONG' },
  { key: 'short' as const, label: isZh.value ? '偏空' : 'SHORT' },
  { key: 'all' as const, label: isZh.value ? `全部 (${scoredTraders.value.length})` : `ALL (${scoredTraders.value.length})` },
])

const sortOptions = computed(() => [
  { key: 'rwaAlphaScore' as const, label: isZh.value ? '美股/大宗 α' : 'STOCKS α' },
  { key: 'rwaVolumeSharePct' as const, label: isZh.value ? '美股/大宗占比' : 'STOCKS %' },
  { key: 'copyableAlphaScore' as const, label: isZh.value ? '可跟单 α' : 'COPYABLE α' },
  { key: 'followerSimRoi30dPct' as const, label: isZh.value ? '跟单30D收益' : 'COPY 30D' },
  { key: 'steadyAlphaScore' as const, label: isZh.value ? '稳健 α' : 'STEADY α' },
  { key: 'agentScore' as const, label: isZh.value ? 'AI 评分' : 'SCORE' },
  { key: 'pnlMonth' as const, label: '30D PNL' },
  { key: 'roi30dPct' as const, label: '30D ROI' },
  { key: 'pnlWeek' as const, label: '7D PNL' },
  { key: 'pnlDay' as const, label: '24H PNL' },
  { key: 'pnlAllTime' as const, label: 'ALL PNL' },
  { key: 'perpEquity' as const, label: isZh.value ? '净值' : 'EQUITY' },
  { key: 'effectiveLeverage' as const, label: isZh.value ? '杠杆' : 'LEV' },
])

const syncAgoLabel = computed(() => {
  if (!dataLastSyncedAt.value) return 'SYNC'
  const m = Math.max(0, Math.round((Date.now() - new Date(dataLastSyncedAt.value).getTime()) / 60000))
  return m < 1 ? '<1m' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`
})

const refreshAll = async () => {
  await fetchLeaderboard(lbQuery.value)
  if (isAuthenticated.value) void fetchFollows()
}

function setTab(next: HubTab, extra: Record<string, string> = {}) {
  activeTab.value = next
  router.replace({ path: '/leaderboard', query: next === 'smart' ? {} : { tab: next, ...extra } })
  if (next === 'follows' && isAuthenticated.value) void fetchFollows()
}

function toggleSort(key: TraderSortKey) {
  if (sortBy.value === key) sortDir.value = sortDir.value === 'desc' ? 'asc' : 'desc'
  else { sortBy.value = key; sortDir.value = key === 'effectiveLeverage' ? 'asc' : 'desc' }
}

function openDrawer(trader: ScoredTrader, mode: DrawerMode = 'positions', initial = {}) {
  drawer.value = { open: true, mode, trader, initial }
}

function fallbackTrader(address: string): ScoredTrader {
  return scoreWallet({
    address, source: null, cohort: null, htRank: null, walletAgeAt: null,
    perpEquity: null, openValue: null, bias: null, pnlDay: null, pnlWeek: null, pnlMonth: null,
    pnlAllTime: null, pnlPercentAllTime: null, volumeAllTime: null, lastSyncedAt: new Date().toISOString(),
  })
}

function tryOpenDeepLink() {
  const addr = String(route.query.trader ?? '').trim()
  if (!/^0x[a-fA-F0-9]{10,42}$/.test(addr)) return
  const mode: DrawerMode = String(route.query.drawer ?? '') === 'copy' ? 'copy' : 'positions'
  const key = `${addr.toLowerCase()}:${mode}`
  if (handledKey.value === key) return
  const found = scoredTraders.value.find((t) => t.address.toLowerCase() === addr.toLowerCase())
  if (!found && (lbLoading.value || (scoredTraders.value.length === 0 && !lbError.value))) return
  handledKey.value = key
  activeTab.value = 'smart'
  const n = (k: string) => (route.query[k] ? Number(route.query[k]) : undefined)
  openDrawer(found ?? fallbackTrader(addr), mode, { ratio: n('ratio'), lev: n('lev'), sl: n('sl') })
}

function onOpenTraderEvent(e: Event) {
  const { address, mode } = (e as CustomEvent<{ address: string; mode?: DrawerMode }>).detail ?? {}
  if (!address) return
  const t = scoredTraders.value.find((x) => x.address.toLowerCase() === address.toLowerCase())
  openDrawer(t ?? fallbackTrader(address), mode ?? 'positions')
}

function onOpenLeadApply() { applyModalOpen.value = true }

function openPromoShare() {
  const best = scoredTraders.value.find((t) => t.copyable)
  const topRoi = best ? (best.rwaSimRoi30dPct ?? best.followerSimRoi30dPct ?? best.roi30dPct) : null
  sharePayload.value = {
    kind: 'promo',
    kicker: isZh.value ? '链上金融 · 24/7 全天候' : 'ON-CHAIN FINANCE · 24/7',
    title: isZh.value ? '美股 · 原油 · 黄金 · 加密 非托管跟单终端' : 'US Stocks, Oil, Gold & Crypto On-Chain Copy',
    subtitle: isZh.value ? '非托管自持仓 · 0% 盈利抽成 · 秒级同步' : 'Non-Custodial · 0% Profit Share · Real-Time Execution',
    heroLabel: topRoi != null ? (isZh.value ? '精选 30D 跟单收益' : 'TOP 30D COPY ROI') : (isZh.value ? '盈利抽成' : 'PROFIT SHARE'),
    heroValue: topRoi != null ? formatSignedPct(topRoi) : (isZh.value ? '0% 抽成' : '0% FEE'),
    heroTone: topRoi != null ? (topRoi >= 0 ? 'up' : 'down') : 'up',
    stats: [
      { label: isZh.value ? '追踪净值' : 'TRACKED TVL', value: formatCompactUsd(telemetry.value.totalEquityUsd) },
      { label: isZh.value ? '可跟单交易员' : 'TRADERS', value: String(displayedTraders.value.length) },
      { label: isZh.value ? '盈利抽成' : 'PROFIT FEE', value: '0%', tone: 'up' },
    ],
    tags: ['US STOCKS', 'OIL & GOLD', 'CRYPTO', 'NON-CUSTODIAL'],
    url: `${getPublicSiteUrl()}/`,
    displayUrl: getPublicSiteHost(),
    shareText: isZh.value
      ? '我在 HyperCoco 24/7 链上交易美股、原油、黄金与加密资产 — 非托管、0% 盈利抽成、一键跟单聪明钱。'
      : '24/7 On-Chain Finance on HyperCoco: copy-trade US Stocks, Oil, Gold & Crypto with 0% profit share and non-custodial execution.',
  }
  shareModalOpen.value = true
}

watch(() => route.query.tab, () => {
  const q = String(route.query.tab ?? '')
  activeTab.value = q === 'follows' ? 'follows' : q === 'kol' ? 'kol' : q === 'favorites' ? 'favorites' : 'smart'
}, { immediate: true })
watch(() => route.query.apply, (v) => { if (v === '1') applyModalOpen.value = true }, { immediate: true })
watch(() => [route.query.trader, route.query.drawer, scoredTraders.value.length, lbLoading.value], tryOpenDeepLink)

onMounted(() => {
  void fetchLeaderboard(lbQuery.value).then(tryOpenDeepLink)
  void loadFavorites()
  void loadTraderNotes()
  if (activeTab.value === 'kol' || activeTab.value === 'favorites') void fetchKolPositions()
  if (isAuthenticated.value) void fetchFollows()
  window.addEventListener('hc:open-trader', onOpenTraderEvent)
  window.addEventListener('hc:open-lead-apply', onOpenLeadApply)
  refreshTimer = setInterval(() => document.visibilityState === 'visible' && void fetchLeaderboard(lbQuery.value), 60_000)
})
onBeforeUnmount(() => {
  window.removeEventListener('hc:open-trader', onOpenTraderEvent)
  window.removeEventListener('hc:open-lead-apply', onOpenLeadApply)
  if (refreshTimer) clearInterval(refreshTimer)
})
</script>

<template>
  <div class="terminal-shell">
    <div class="rwa-hero-strip">
      <div class="rwa-hero-copy">
        <span class="rwa-pill mono">ON-CHAIN · 24/7</span>
        <span class="rwa-headline">
          {{ isZh ? '24/7 非托管链上金融（美股 · 原油 · 黄金 · 加密）跟单带单 · 0% 盈利抽成 · 秒级同步' : '24/7 Non-Custodial On-Chain Finance (US Stocks, Oil, Gold & Crypto) · 0% Profit Share · Real-Time Sync' }}
        </span>
      </div>
      <div class="hero-actions">
        <button type="button" class="share-hero-btn" @click="openPromoShare">{{ isZh ? '分享 (X / TG)' : 'Share (X / TG)' }}</button>
        <button type="button" class="lead-apply-btn" @click="applyModalOpen = true">{{ isZh ? '[TG 群主申请 · 50% 返佣]' : '[TG Group Partner · 50%]' }}</button>
      </div>
    </div>

    <div class="cmd-bar">
      <div class="cmd-tabs" role="tablist">
        <button type="button" role="tab" class="cmd-tab" :class="{ active: activeTab === 'smart' }" :aria-selected="activeTab === 'smart'" @click="setTab('smart')">
          <span>{{ isZh ? '精选稳健' : 'Curated Steady' }}</span>
          <span class="cnt mono tnum">{{ displayedTraders.length }}</span>
        </button>
        <button type="button" role="tab" class="cmd-tab" :class="{ active: activeTab === 'kol' }" :aria-selected="activeTab === 'kol'" @click="setTab('kol'); fetchKolPositions()">
          <span>{{ isZh ? '知名 KOL 实盘' : 'KOL Live' }}</span>
          <span v-if="kols.length > 0" class="cnt mono tnum">{{ kols.length }}</span>
        </button>
        <button type="button" role="tab" class="cmd-tab" :class="{ active: activeTab === 'favorites' }" :aria-selected="activeTab === 'favorites'" @click="setTab('favorites')">
          <span>★ {{ isZh ? '我的收藏' : 'Favorites' }}</span>
          <span class="cnt mono tnum">{{ favoriteCount }}</span>
        </button>
        <button type="button" role="tab" class="cmd-tab" :class="{ active: activeTab === 'follows' }" :aria-selected="activeTab === 'follows'" @click="setTab('follows')">
          <span>{{ isZh ? '我的跟单' : 'My Copies' }}</span>
          <span v-if="activeFollows.length > 0" class="cnt mono tnum is-accent">{{ activeFollows.length }}</span>
        </button>
      </div>
      <div class="cmd-right">
        <button type="button" class="wire-btn" :disabled="lbLoading" @click="refreshAll">
          <svg :class="{ spinning: lbLoading }" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6M13.5 2.75v2.75h-2.75" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ isZh ? '刷新' : 'Sync' }}</span>
        </button>
      </div>
    </div>

    <section v-if="activeTab === 'smart'" class="blotter-section">
      <div class="boutique-bar">
        <div class="boutique-left">
          <span class="boutique-pill">
            <i class="gate-dot" />
            {{
              boutiqueMode
                ? (displayedTraders.length === 0 && !lbLoading
                    ? (isZh ? '精品稳健榜 · 当前筛选匹配 0 位稳健精选交易员' : 'Boutique Steady · 0 steady traders match current filter')
                    : (isZh ? `精品稳健榜 · 已自动过滤 ${gamblersExcludedCount || excludedCount} 个高杠杆/高回撤地址` : `Boutique Steady · ${gamblersExcludedCount || excludedCount} high-leverage gamblers filtered out`))
                : (isZh ? `全部可跟单交易员 (${displayedTraders.length})` : `All Copyable Traders (${displayedTraders.length})`)
            }}
          </span>
          <div class="boutique-toggle" role="group">
            <button type="button" class="bt-btn" :class="{ active: boutiqueMode }" @click="setBoutiqueMode(true)">{{ isZh ? '精选稳健 (默认)' : 'Curated Steady' }}</button>
            <button type="button" class="bt-btn" :class="{ active: !boutiqueMode }" @click="setBoutiqueMode(false)">{{ isZh ? '全部交易员' : 'All Traders' }}</button>
          </div>
        </div>
      </div>

      <TelemetryStrip :telemetry="telemetry" :sync-ago-label="syncAgoLabel" :is-zh="isZh" />

      <div class="sector-strip">
        <button v-for="tab in rwaSectorTabs" :key="tab.key" type="button" class="sector-chip" :class="{ active: activeSectorKey === tab.key }" @click="selectSectorTab(tab)">
          {{ isZh ? tab.zh : tab.en }}
        </button>
      </div>

      <div class="sub-bar">
        <div class="preset-strip">
          <button v-for="p in presets" :key="p.key" type="button" class="preset-wire" :class="{ active: preset === p.key }" @click="preset = p.key">{{ p.label }}</button>
        </div>
        <div class="query-strip">
          <div class="cmd-input">
            <span class="mono is-faint">/</span>
            <input v-model="searchQuery" type="text" :placeholder="isZh ? '搜索 0x 地址、标签或备注' : 'Search 0x, label, or note'" />
          </div>
          <select v-model="sortBy" class="cmd-select" :aria-label="isZh ? '排序' : 'Sort'">
            <option v-for="opt in sortOptions" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
          </select>
        </div>
      </div>

      <AlphaMatrix
        :traders="displayedTraders"
        :total-count="scoredTraders.length"
        :boutique-mode="boutiqueMode"
        :has-active-query="Boolean(searchQuery.trim() || preset !== 'rwa_alpha')"
        :loading="lbLoading"
        :error="lbError"
        :sort-by="sortBy"
        :sort-dir="sortDir"
        :copied="copiedAddresses"
        :is-zh="isZh"
        @retry="refreshAll"
        @reset="preset = 'all'; searchQuery = ''"
        @switch-all="setBoutiqueMode(false)"
        @sort="toggleSort"
        @open="openDrawer"
        @note="openNoteModal"
      />
    </section>

    <section v-else-if="activeTab === 'kol'" class="blotter-section">
      <KolPositionsBoard :traders="scoredTraders" :is-zh="isZh" @open="openDrawer" @note="openNoteModal" />
    </section>

    <section v-else-if="activeTab === 'favorites'" class="blotter-section">
      <div v-if="favoriteTraders.length === 0" class="fav-empty">
        <div class="fav-empty-icon">☆</div>
        <h3>{{ isZh ? '还没有收藏任何交易员' : 'No Starred Traders Yet' }}</h3>
        <p>{{ isZh ? '在“精选稳健”或“知名 KOL 实盘”中点击 ☆ 即可收藏，方便随时跟踪与一键跟单。' : 'Click ☆ on any trader in Curated Steady or KOL Live to bookmark them here for quick tracking and 1-click copy.' }}</p>
        <button type="button" class="mls-cta" @click="setTab('smart')">{{ isZh ? '去逛逛精选稳健榜 →' : 'Browse Curated Steady →' }}</button>
      </div>
      <div v-else class="fav-grid">
        <article v-for="ft in favoriteTraders" :key="ft.address" class="fav-card" @click="openDrawer(ft, 'positions')">
          <div class="fc-head">
            <div class="fc-title">
              <span class="fc-name">{{ getTraderAlias(ft.address) || ft.leadProfile?.displayName || ft.kol?.name || ft.shortAddress }}</span>
              <span class="fc-addr mono is-faint">{{ ft.shortAddress }}</span>
            </div>
            <div class="fc-head-actions">
              <button type="button" class="fc-note-btn" :title="isZh ? '编辑备注' : 'Edit note'" @click.stop="openNoteModal(ft.address, ft.leadProfile?.displayName ?? ft.kol?.name ?? ft.shortAddress)">✎</button>
              <button type="button" class="fc-star active" :title="isZh ? '取消收藏' : 'Remove favorite'" @click.stop="toggleFavorite(ft.address, ft.leadProfile?.displayName ?? ft.kol?.name ?? ft.shortAddress)">★</button>
            </div>
          </div>
          <p v-if="getTraderNote(ft.address)?.note" class="fc-note-preview">{{ getTraderNote(ft.address)!.note }}</p>
          <div class="fc-metrics mono tnum">
            <div><span>{{ isZh ? '账户净值' : 'Equity' }}</span><b>{{ formatCompactUsd(ft.perpEquity) }}</b></div>
            <div>
              <span>{{ isZh ? '30D 跟单收益' : '30D Copy ROI' }}</span>
              <b :class="(ft.rwaSimRoi30dPct ?? ft.followerSimRoi30dPct ?? ft.roi30dPct) >= 0 ? 'is-up' : 'is-down'">
                {{ formatSignedPct(ft.rwaSimRoi30dPct ?? ft.followerSimRoi30dPct ?? ft.roi30dPct) }}
              </b>
            </div>
            <div><span>{{ isZh ? '最大回撤' : 'Max DD' }}</span><b class="is-warn">{{ ft.maxDrawdown30d != null ? `-${ft.maxDrawdown30d.toFixed(1)}%` : '—' }}</b></div>
          </div>
          <div class="fc-actions">
            <button type="button" class="fc-btn" @click.stop="toggleFavorite(ft.address)">{{ isZh ? '取消收藏' : 'Unstar' }}</button>
            <button type="button" class="fc-btn fc-btn--primary" @click.stop="openDrawer(ft, 'copy')">{{ isZh ? '一键跟单' : 'Copy' }}</button>
          </div>
        </article>
      </div>
    </section>

    <section v-else class="blotter-section">
      <LiveFollowTable />
    </section>

    <TraderInspectorDrawer v-model:open="drawer.open" :trader="drawer.trader" :mode="drawer.mode" :initial="drawer.initial" @copied="setTab('follows')" />
    <LeadTraderApplyModal v-model:open="applyModalOpen" :is-zh="isZh" @applied="refreshAll" />
    <ShareCardModal v-model="shareModalOpen" :payload="sharePayload" filename="hypercoco-onchain-finance.png" />
    <TraderNoteModal v-model:open="noteModal.open" :address="noteModal.address" :default-label="noteModal.defaultLabel" :is-zh="isZh" />
  </div>
</template>

<style scoped lang="scss">
@use '../components/CopyWorkbench/shared.scss';
.terminal-shell { display: flex; flex-direction: column; padding: 0 0 24px; }
.gate-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--hc-accent); flex-shrink: 0; }
.rwa-hero-strip { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 9px 12px; margin-top: 8px; border: 1px solid var(--hc-line-strong); border-left: 2px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); }
.rwa-hero-copy, .hero-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rwa-pill { padding: 1px 6px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius-sm, 2px); background: var(--hc-accent-soft); color: var(--hc-accent); font-size: 11px; font-weight: 700; }
.rwa-headline { font-family: var(--hc-font-ui); font-size: 12.5px; font-weight: 600; color: var(--hc-ink); }
.share-hero-btn { height: 26px; padding: 0 10px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-ink); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } }
.lead-apply-btn, .mls-cta { height: 26px; padding: 0 10px; border: 1px solid var(--hc-accent); border-radius: var(--hc-radius, 3px); background: var(--hc-accent); color: var(--hc-accent-ink, #061019); font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; &:hover { opacity: 0.92; } }
.sector-strip { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 8px 0 4px; border-bottom: 1px solid var(--hc-line); }
.sector-chip { height: 26px; padding: 0 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-muted); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; &:hover { border-color: var(--hc-line-strong); color: var(--hc-ink); } &.active { border-color: var(--hc-accent); background: var(--hc-accent-soft); color: var(--hc-accent); font-weight: 600; } }
.boutique-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--hc-line); }
.boutique-left { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.boutique-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--hc-muted); }
.boutique-toggle { display: inline-flex; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); overflow: hidden; }
.bt-btn { height: 24px; padding: 0 10px; border: none; background: transparent; color: var(--hc-muted); font-size: 11.5px; cursor: pointer; &.active { background: var(--hc-accent-soft); color: var(--hc-accent); font-weight: 600; } }
.fav-empty { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 40px 20px; margin-top: 12px; border: 1px dashed var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); h3 { margin: 0; font-size: 15px; } p { margin: 0 0 6px; font-size: 12.5px; color: var(--hc-muted); max-width: 440px; } }
.fav-empty-icon { font-size: 28px; color: var(--hc-warn); }
.fav-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding-top: 12px; }
.fav-card { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: var(--hc-surface-2); cursor: pointer; &:hover { border-color: var(--hc-accent); } }
.fc-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.fc-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.fc-name { font-size: 14px; font-weight: 700; color: var(--hc-ink); }
.fc-addr { font-size: 11px; }
.fc-head-actions { display: inline-flex; align-items: center; gap: 4px; }
.fc-star { border: none; background: transparent; font-size: 16px; color: var(--hc-warn); cursor: pointer; }
.fc-note-btn { border: none; background: transparent; font-size: 13px; color: var(--hc-faint); cursor: pointer; &:hover { color: var(--hc-accent); } }
.fc-note-preview { margin: 0; font-size: 11.5px; color: var(--hc-muted); padding: 4px 8px; border-left: 2px solid var(--hc-accent); background: var(--hc-bg); }
.fc-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 8px 10px; border: 1px solid var(--hc-line); border-radius: var(--hc-radius, 3px); background: var(--hc-bg); > div { display: flex; flex-direction: column; gap: 2px; span { font-size: 10px; color: var(--hc-faint); } b { font-size: 12px; color: var(--hc-ink); } } }
.fc-actions { display: flex; gap: 6px; }
.fc-btn { flex: 1; height: 26px; border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius, 3px); background: transparent; color: var(--hc-ink); font-size: 11.5px; font-weight: 600; cursor: pointer; &:hover { border-color: var(--hc-accent); color: var(--hc-accent); } &.fc-btn--primary { border-color: var(--hc-accent); background: var(--hc-accent); color: var(--hc-accent-ink, #061019); &:hover { opacity: 0.92; color: var(--hc-accent-ink, #061019); } } }
@media (max-width: 900px) { .fav-grid { grid-template-columns: 1fr; } }
</style>
