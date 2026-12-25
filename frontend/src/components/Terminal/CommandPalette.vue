<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import useI18n from '@/hooks/useI18n'
import { usePerpList, displayCoin } from '@/hooks/usePerpList'
import { useCommandPalette } from '@/composables/useCommandPalette'

const { open, hide, toggle } = useCommandPalette()
const router = useRouter()
const { locale } = useI18n()
const isZh = computed(() => String(locale.value || '').toLowerCase().startsWith('zh'))
const { perpList, stockList } = usePerpList()

const q = ref('')
const idx = ref(0)
const input = ref<HTMLInputElement | null>(null)

interface Cmd { key: string; label: string; hint: string; run: () => void }
const ADDR = /^0x[a-fA-F0-9]{40}$/

const FEATURED_MARKETS: Array<{ sym: string; venue: 'core' | 'xyz' }> = [
  { sym: 'NVDA', venue: 'xyz' }, { sym: 'TSLA', venue: 'xyz' }, { sym: 'MSTR', venue: 'xyz' },
  { sym: 'COIN', venue: 'xyz' }, { sym: 'GOLD', venue: 'xyz' }, { sym: 'SILVER', venue: 'xyz' },
  { sym: 'CL', venue: 'xyz' }, { sym: 'XYZ100', venue: 'xyz' }, { sym: 'BTC', venue: 'core' }, { sym: 'ETH', venue: 'core' },
]

function openTrader(address: string) {
  window.dispatchEvent(new CustomEvent('hc:open-trader', { detail: { address, mode: 'copy' } }))
  router.push({ path: '/leaderboard', query: { trader: address, drawer: '1' } })
}

const commands = computed<Cmd[]>(() => {
  const term = q.value.trim()
  const out: Cmd[] = []
  if (ADDR.test(term)) {
    out.push({ key: 'trader', label: isZh.value ? `查看交易员 ${term.slice(0, 8)}…` : `inspect trader ${term.slice(0, 8)}…`, hint: 'OPEN_DRAWER', run: () => openTrader(term) })
  }
  const nav: Cmd[] = [
    {
      key: 'lead-apply',
      label: isZh.value ? '申请成为 TG 群主合伙人 (赚 50% 返佣)' : 'Apply as TG Group Partner (50% Rebate)',
      hint: 'PARTNER_50%',
      run: () => { window.dispatchEvent(new CustomEvent('hc:open-lead-apply')); router.push('/leaderboard?apply=1') },
    },
    { key: 'copy', label: isZh.value ? '链上金融跟单工作台' : 'On-Chain Copy Workbench', hint: '/leaderboard', run: () => router.push('/leaderboard') },
    { key: 'follows', label: isZh.value ? '我的跟单' : 'My Copies', hint: '/leaderboard?tab=follows', run: () => router.push('/leaderboard?tab=follows') },
    { key: 'markets', label: isZh.value ? '美股·商品·加密市场' : 'Markets (Stocks & Crypto)', hint: '/trade', run: () => router.push('/trade') },
    { key: 'assets', label: isZh.value ? '资产与返佣' : 'Portfolio & Rebates', hint: '/assets', run: () => router.push('/assets') },
  ]
  const lower = term.toLowerCase()
  out.push(...nav.filter((n) => !lower || n.label.toLowerCase().includes(lower) || n.key.includes(lower)))

  if (!ADDR.test(term)) {
    const matchedMarkets = FEATURED_MARKETS.filter((m) => !lower || m.sym.toLowerCase().includes(lower))
    for (const m of matchedMarkets) {
      out.push({
        key: `feat-${m.venue}-${m.sym}`,
        label: isZh.value ? `交易 ${m.sym}${m.venue === 'xyz' ? ' · 美股/商品' : ''}` : `trade ${m.sym}${m.venue === 'xyz' ? ' · Stocks & Oil' : ''}`,
        hint: `/trade/${m.venue}/${m.sym}`,
        run: () => router.push(`/trade/${m.venue}/${m.sym}`),
      })
    }
    if (lower) {
      const seen = new Set(matchedMarkets.map((m) => m.sym))
      for (const s of stockList.value) {
        const c = displayCoin(s.universe.name)
        if (!seen.has(c) && c.toLowerCase().startsWith(lower)) {
          seen.add(c)
          out.push({ key: `xyz-${c}`, label: `trade ${c} · 24/7`, hint: `/trade/xyz/${c}`, run: () => router.push(`/trade/xyz/${c}`) })
          if (out.length >= 16) break
        }
      }
      for (const p of perpList.value) {
        const c = displayCoin(p.universe.name)
        if (!seen.has(c) && c.toLowerCase().startsWith(lower)) {
          seen.add(c)
          out.push({ key: `core-${c}`, label: `trade ${c}`, hint: `/trade/core/${c}`, run: () => router.push(`/trade/core/${c}`) })
          if (out.length >= 18) break
        }
      }
    }
  }
  return out
})

watch(commands, () => { idx.value = 0 })
watch(open, async (v) => { if (v) { q.value = ''; idx.value = 0; await nextTick(); input.value?.focus() } })

function exec(c?: Cmd) { if (!c) return; hide(); c.run() }
function onKey(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement | null)?.tagName
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); toggle(); return }
  if (e.key === '/' && !typing && !open.value) { e.preventDefault(); open.value = true; return }
  if (e.key === 'Escape' && open.value) hide()
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function onInputKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); idx.value = Math.min(idx.value + 1, commands.value.length - 1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); idx.value = Math.max(idx.value - 1, 0) }
  else if (e.key === 'Enter') { e.preventDefault(); exec(commands.value[idx.value]) }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="cp-mask" @click.self="hide">
      <div class="cp-box" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="cp-input-row mono">
          <span class="cp-prompt">coco@hl:~$</span>
          <input ref="input" v-model="q" class="cp-input mono" type="text" spellcheck="false" autocomplete="off" :placeholder="isZh ? '输入命令、美股/黄金/原油标的或 0x 地址' : 'type command, stock, gold, oil, or 0x address'" @keydown="onInputKey" />
          <span class="cp-esc">ESC</span>
        </div>
        <ul class="cp-list">
          <li v-for="(c, i) in commands" :key="c.key" class="cp-item" :class="{ on: i === idx }" @mouseenter="idx = i" @click="exec(c)">
            <span class="cp-label">{{ c.label }}</span>
            <span class="cp-hint mono">{{ c.hint }}</span>
          </li>
          <li v-if="!commands.length" class="cp-empty">{{ isZh ? '无匹配命令' : 'no matching command' }}</li>
        </ul>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cp-mask { position: fixed; inset: 0; z-index: 3000; background: color-mix(in srgb, var(--hc-bg) 70%, transparent); backdrop-filter: blur(2px); display: flex; justify-content: center; padding-top: 14vh; }
.cp-box { width: min(560px, 92vw); height: fit-content; background: var(--hc-bg); border: 1px solid var(--hc-line-strong); border-radius: var(--hc-radius-lg); box-shadow: var(--hc-shadow-overlay); overflow: hidden; }
.cp-input-row { display: flex; align-items: center; gap: 10px; padding: 0 12px; height: 44px; border-bottom: 1px solid var(--hc-line); font-size: 13px; }
.cp-prompt { color: var(--hc-accent); white-space: nowrap; }
.cp-input { flex: 1; min-width: 0; background: transparent; border: 0; outline: 0; color: var(--hc-ink); font-size: 13px; &::placeholder { color: var(--hc-faint); } }
.cp-esc { font-size: 10px; color: var(--hc-faint); border: 1px solid var(--hc-line); border-radius: var(--hc-radius-sm); padding: 2px 4px; }
.cp-list { list-style: none; max-height: 360px; overflow-y: auto; padding: 4px 0; }
.cp-item { display: flex; justify-content: space-between; gap: 12px; padding: 8px 14px; font-size: 13px; cursor: pointer; color: var(--hc-ink); &.on { background: var(--hc-hover); box-shadow: inset 2px 0 0 var(--hc-accent); } }
.cp-hint { color: var(--hc-faint); font-size: 11px; }
.cp-empty { padding: 14px; font-size: 12.5px; color: var(--hc-muted); }
</style>
