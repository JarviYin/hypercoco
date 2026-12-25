import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

export interface BookLevel {
  px: number
  pxStr: string
  sz: number
  total: number
  depthPct: number
  n: number
  flash?: boolean
}

export interface LiveTrade {
  tid: number
  px: number
  pxStr: string
  sz: number
  szStr: string
  side: 'buy' | 'sell'
  time: number
  isNew: boolean
}

interface HlBookLevelRaw {
  px: string
  sz: string
  n: number
}

interface HlTradeRaw {
  coin: string
  side: string
  px: string
  sz: string
  time: number
  tid?: number
}

const HL_WS_URL = 'wss://api.hyperliquid.xyz/ws'
const MAX_BOOK_ROWS = 11
const MAX_TRADES = 30
const PING_INTERVAL_MS = 25_000

export function useOrderBookWs(coin: Ref<string>) {
  const asks = ref<BookLevel[]>([])
  const bids = ref<BookLevel[]>([])
  const midPx = ref<number | null>(null)
  const spreadUsd = ref<number | null>(null)
  const spreadPct = ref<number | null>(null)
  const priceDirection = ref<'up' | 'down' | 'flat'>('flat')
  const recentTrades = ref<LiveTrade[]>([])
  const wsConnected = ref(false)

  let ws: WebSocket | null = null
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let dirResetTimer: ReturnType<typeof setTimeout> | null = null
  let activeCoin = ''
  let disposed = false
  let reconnectAttempts = 0
  let prevBidSizes = new Map<string, number>()
  let prevAskSizes = new Map<string, number>()
  let lastMid: number | null = null

  function clearTimers() {
    if (pingTimer) {
      clearInterval(pingTimer)
      pingTimer = null
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (dirResetTimer) {
      clearTimeout(dirResetTimer)
      dirResetTimer = null
    }
  }

  function sendJson(payload: Record<string, unknown>) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload))
    }
  }

  function subscribeCoin(targetCoin: string) {
    if (!targetCoin) return
    sendJson({ method: 'subscribe', subscription: { type: 'l2Book', coin: targetCoin } })
    sendJson({ method: 'subscribe', subscription: { type: 'trades', coin: targetCoin } })
  }

  function unsubscribeCoin(targetCoin: string) {
    if (!targetCoin) return
    sendJson({ method: 'unsubscribe', subscription: { type: 'l2Book', coin: targetCoin } })
    sendJson({ method: 'unsubscribe', subscription: { type: 'trades', coin: targetCoin } })
  }

  function resetData() {
    asks.value = []
    bids.value = []
    midPx.value = null
    spreadUsd.value = null
    spreadPct.value = null
    priceDirection.value = 'flat'
    recentTrades.value = []
    prevBidSizes.clear()
    prevAskSizes.clear()
    lastMid = null
  }

  function handleL2Book(data: { coin?: string; levels?: [HlBookLevelRaw[], HlBookLevelRaw[]] }) {
    if (!data?.levels || data.levels.length < 2) return
    if (data.coin && data.coin.toUpperCase() !== activeCoin.toUpperCase()) return

    const rawBids = (data.levels[0] ?? [])
      .map((l) => ({ px: Number(l.px), pxStr: l.px, sz: Number(l.sz), n: l.n }))
      .filter((l) => Number.isFinite(l.px) && Number.isFinite(l.sz) && l.sz > 0)
      .sort((a, b) => b.px - a.px)
      .slice(0, MAX_BOOK_ROWS)

    const rawAsks = (data.levels[1] ?? [])
      .map((l) => ({ px: Number(l.px), pxStr: l.px, sz: Number(l.sz), n: l.n }))
      .filter((l) => Number.isFinite(l.px) && Number.isFinite(l.sz) && l.sz > 0)
      .sort((a, b) => a.px - b.px)
      .slice(0, MAX_BOOK_ROWS)

    let bidCum = 0
    const nextBids: BookLevel[] = rawBids.map((b) => {
      bidCum += b.sz
      const prev = prevBidSizes.get(b.pxStr)
      return {
        ...b,
        total: bidCum,
        depthPct: 0,
        flash: prev !== undefined && prev !== b.sz,
      }
    })

    let askCum = 0
    const asksClosestFirst: BookLevel[] = rawAsks.map((a) => {
      askCum += a.sz
      const prev = prevAskSizes.get(a.pxStr)
      return {
        ...a,
        total: askCum,
        depthPct: 0,
        flash: prev !== undefined && prev !== a.sz,
      }
    })

    const maxTotal = Math.max(bidCum, askCum, 1e-12)
    for (const b of nextBids) b.depthPct = Math.min(100, (b.total / maxTotal) * 100)
    for (const a of asksClosestFirst) a.depthPct = Math.min(100, (a.total / maxTotal) * 100)

    prevBidSizes = new Map(nextBids.map((b) => [b.pxStr, b.sz]))
    prevAskSizes = new Map(asksClosestFirst.map((a) => [a.pxStr, a.sz]))

    // Asks render top-to-bottom with lowest ask closest to the spread
    asks.value = asksClosestFirst.slice().reverse()
    bids.value = nextBids

    const bestBid = nextBids[0]?.px ?? null
    const bestAsk = asksClosestFirst[0]?.px ?? null
    if (bestBid !== null && bestAsk !== null) {
      const nextMid = (bestBid + bestAsk) / 2
      const sp = Math.max(0, bestAsk - bestBid)
      if (lastMid !== null && nextMid !== lastMid) {
        priceDirection.value = nextMid > lastMid ? 'up' : 'down'
        if (dirResetTimer) clearTimeout(dirResetTimer)
        dirResetTimer = setTimeout(() => {
          priceDirection.value = 'flat'
        }, 480)
      }
      lastMid = nextMid
      midPx.value = nextMid
      spreadUsd.value = sp
      spreadPct.value = nextMid > 0 ? (sp / nextMid) * 100 : 0
    }
  }

  function handleTrades(data: HlTradeRaw[]) {
    if (!Array.isArray(data) || data.length === 0) return
    const existingTids = new Set(recentTrades.value.map((t) => t.tid))
    const hadExisting = recentTrades.value.length > 0
    const incoming: LiveTrade[] = []

    for (const raw of data) {
      if (raw.coin && raw.coin.toUpperCase() !== activeCoin.toUpperCase()) continue
      const px = Number(raw.px)
      const sz = Number(raw.sz)
      if (!Number.isFinite(px) || !Number.isFinite(sz)) continue
      const tid = raw.tid ?? raw.time * 1000 + Math.floor(Math.random() * 1000)
      if (existingTids.has(tid)) continue
      existingTids.add(tid)
      incoming.push({
        tid,
        px,
        pxStr: raw.px,
        sz,
        szStr: raw.sz,
        side: raw.side === 'B' ? 'buy' : 'sell',
        time: raw.time,
        isNew: hadExisting,
      })
    }

    if (incoming.length === 0) return
    incoming.sort((a, b) => b.time - a.time || b.tid - a.tid)
    recentTrades.value = [...incoming, ...recentTrades.value].slice(0, MAX_TRADES)
  }

  function connect() {
    if (disposed || typeof WebSocket === 'undefined') return
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return

    try {
      ws = new WebSocket(HL_WS_URL)
    } catch {
      scheduleReconnect()
      return
    }

    ws.onopen = () => {
      wsConnected.value = true
      reconnectAttempts = 0
      if (activeCoin) subscribeCoin(activeCoin)
      if (pingTimer) clearInterval(pingTimer)
      pingTimer = setInterval(() => {
        sendJson({ method: 'ping' })
      }, PING_INTERVAL_MS)
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { channel?: string; data?: unknown }
        if (msg.channel === 'l2Book' && msg.data) {
          handleL2Book(msg.data as { coin?: string; levels?: [HlBookLevelRaw[], HlBookLevelRaw[]] })
        } else if (msg.channel === 'trades' && Array.isArray(msg.data)) {
          handleTrades(msg.data as HlTradeRaw[])
        }
      } catch {
        // ignore malformed frames
      }
    }

    ws.onclose = () => {
      wsConnected.value = false
      if (pingTimer) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      ws = null
      if (!disposed) scheduleReconnect()
    }

    ws.onerror = () => {
      wsConnected.value = false
    }
  }

  function scheduleReconnect() {
    if (disposed || reconnectTimer) return
    const delay = Math.min(10_000, 1000 * Math.pow(1.5, reconnectAttempts))
    reconnectAttempts += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  watch(
    coin,
    (nextCoin, prevCoin) => {
      const normalized = nextCoin.trim()
      if (prevCoin && prevCoin !== normalized) {
        unsubscribeCoin(prevCoin)
      }
      activeCoin = normalized
      resetData()
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        connect()
      } else if (ws.readyState === WebSocket.OPEN && activeCoin) {
        subscribeCoin(activeCoin)
      }
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    disposed = true
    if (activeCoin) unsubscribeCoin(activeCoin)
    clearTimers()
    if (ws) {
      ws.onclose = null
      ws.close()
      ws = null
    }
    wsConnected.value = false
  })

  return {
    asks,
    bids,
    midPx,
    spreadUsd,
    spreadPct,
    priceDirection,
    recentTrades,
    wsConnected,
  }
}
