// 格式化24小时变化
export const formatChange = (change: number): string => {
    const sign = change >= 0 ? '+' : ''
    return `${sign}${change.toFixed(2)}%`
}

// 格式化成交量
export const formatVolume = (volume: number): string => {
    if (volume >= 1e9) {
        return `${(volume / 1e9).toFixed(2)}B`
    } else if (volume >= 1e6) {
        return `${(volume / 1e6).toFixed(2)}M`
    } else if (volume >= 1e3) {
        return `${(volume / 1e3).toFixed(2)}K`
    } else {
        return volume.toFixed(2)
    }
}

// 位数太多，使用逗号分隔的格式
export const formatVolume2 = (volume: number): string => {
    return volume.toLocaleString()
}

// ───────── v2.0 shared terminal formatters ─────────
type Num = number | string | null | undefined
const toNum = (v: Num): number | null => {
    if (v === null || v === undefined || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
}

export const shortAddr = (addr?: string | null, head = 6, tail = 4): string =>
    addr ? (addr.length <= head + tail + 1 ? addr : `${addr.slice(0, head)}…${addr.slice(-tail)}`) : ''
export const shortenAddress = shortAddr

export const fmtCompactUsd = (val?: Num, opts: { signed?: boolean; decimals?: number } = {}): string => {
    const n = toNum(val)
    if (n === null) return '—'
    const d = opts.decimals ?? 2
    const abs = Math.abs(n)
    const sign = n < 0 ? '-' : opts.signed && n > 0 ? '+' : ''
    const body =
        abs >= 1e9 ? `${(abs / 1e9).toFixed(d)}B`
        : abs >= 1e6 ? `${(abs / 1e6).toFixed(d)}M`
        : abs >= 1e3 ? `${(abs / 1e3).toFixed(d)}K`
        : abs.toFixed(d)
    return `${sign}$${body}`
}
export const formatCompactUsd = fmtCompactUsd

export const fmtPct = (val?: Num, opts: { signed?: boolean; decimals?: number } = {}): string => {
    const n = toNum(val)
    if (n === null) return '—'
    const sign = n < 0 ? '-' : opts.signed && n > 0 ? '+' : ''
    return `${sign}${Math.abs(n).toFixed(opts.decimals ?? 2)}%`
}

export const fmtPrice = (val?: Num): string => {
    const n = toNum(val)
    if (n === null) return '—'
    const abs = Math.abs(n)
    const d = abs >= 1000 ? 2 : abs >= 1 ? 3 : abs >= 0.01 ? 5 : 7
    return n.toLocaleString('en-US', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d })
}
export const formatPrice = fmtPrice

export const fmtSharpe = (val?: number | null): string => {
    const n = toNum(val)
    return n === null ? '—' : n.toFixed(1)
}

export const fmtFreq = (tradesPerDay?: number | null): string => {
    const n = toNum(tradesPerDay)
    return n === null ? '—' : `${n.toFixed(1)}/d`
}

export const fmtAgo = (ts?: number | string | Date | null, lang: 'zh' | 'en' = 'en'): string => {
    if (ts === null || ts === undefined || ts === '') return '—'
    const ms = ts instanceof Date ? ts.getTime() : typeof ts === 'number' ? ts : Date.parse(ts)
    if (!Number.isFinite(ms)) return '—'
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000))
    const zh = lang === 'zh'
    if (s < 60) return zh ? `${s}秒前` : `${s}s ago`
    if (s < 3600) return zh ? `${Math.floor(s / 60)}分钟前` : `${Math.floor(s / 60)}m ago`
    if (s < 86400) return zh ? `${Math.floor(s / 3600)}小时前` : `${Math.floor(s / 3600)}h ago`
    return zh ? `${Math.floor(s / 86400)}天前` : `${Math.floor(s / 86400)}d ago`
}

export const copyToClipboard = async (text: string): Promise<boolean> => {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch {
        /* fall through to legacy path */
    }
    try {
        const el = document.createElement('textarea')
        el.value = text
        el.style.position = 'fixed'
        el.style.opacity = '0'
        document.body.appendChild(el)
        el.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(el)
        return ok
    } catch {
        return false
    }
}

export const fmtHoldTime = (minutes?: number | null, lang: 'zh' | 'en' = 'en'): string => {
    const m = toNum(minutes)
    if (m === null || m < 0) return '—'
    const zh = lang === 'zh'
    if (m < 60) return zh ? `${Math.round(m)}分钟` : `${Math.round(m)}m`
    const h = m / 60
    if (h < 48) return zh ? `${h.toFixed(1)}小时` : `${h.toFixed(1)}h`
    const d = h / 24
    return zh ? `${d.toFixed(1)}天` : `${d.toFixed(1)}d`
}

export const fmtPf = (pf?: number | null): string => {
    const n = toNum(pf)
    if (n === null || n < 0) return '—'
    return n.toFixed(2)
}
