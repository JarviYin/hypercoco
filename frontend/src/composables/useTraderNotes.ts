import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'

export interface TraderNoteEntry {
  alias: string
  note: string
  updatedAt: string
}

const STORAGE_KEY = 'hc_trader_notes_v1'
const ADDR_RE = /^0x[a-f0-9]{40}$/

function readStored(): Record<string, TraderNoteEntry> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, TraderNoteEntry> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const addr = k.trim().toLowerCase()
      if (!ADDR_RE.test(addr) || !v || typeof v !== 'object') continue
      const item = v as { alias?: unknown; note?: unknown; updatedAt?: unknown }
      const alias = typeof item.alias === 'string' ? item.alias.trim().slice(0, 40) : ''
      const note = typeof item.note === 'string' ? item.note.trim().slice(0, 300) : ''
      if (!alias && !note) continue
      out[addr] = {
        alias,
        note,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeStored(map: Record<string, TraderNoteEntry>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    /* ignore storage quota errors */
  }
}

const notes = ref<Record<string, TraderNoteEntry>>(
  typeof window !== 'undefined' ? readStored() : {},
)
let loadedOnce = false

export function useTraderNotes() {
  const { api, jwt, baseUrl } = useApi()
  const { isAuthenticated } = useAuth()
  const { locale } = useI18n()

  function getTraderNote(address?: string | null): TraderNoteEntry | null {
    if (!address) return null
    const norm = address.trim().toLowerCase()
    return notes.value[norm] ?? null
  }

  function getTraderAlias(address?: string | null): string {
    return getTraderNote(address)?.alias ?? ''
  }

  async function loadTraderNotes(force = false): Promise<void> {
    if (loadedOnce && !force) return
    loadedOnce = true
    if (!isAuthenticated.value) return
    try {
      const res = await api.get<{ notes?: Record<string, TraderNoteEntry> }>('/api/leads/notes')
      if (res?.notes && typeof res.notes === 'object') {
        const merged: Record<string, TraderNoteEntry> = { ...notes.value }
        for (const [k, v] of Object.entries(res.notes)) {
          const addr = k.trim().toLowerCase()
          if (!ADDR_RE.test(addr) || !v) continue
          const alias = String(v.alias ?? '').trim().slice(0, 40)
          const note = String(v.note ?? '').trim().slice(0, 300)
          if (!alias && !note) continue
          merged[addr] = {
            alias,
            note,
            updatedAt: v.updatedAt || new Date().toISOString(),
          }
        }
        notes.value = merged
        writeStored(merged)
      }
    } catch {
      /* gracefully no-op on 401/404 or offline */
    }
  }

  async function saveTraderNote(address: string, alias: string, note: string): Promise<void> {
    const norm = address.trim().toLowerCase()
    if (!ADDR_RE.test(norm)) return

    const cleanAlias = alias.trim().slice(0, 40)
    const cleanNote = note.trim().slice(0, 300)

    if (!cleanAlias && !cleanNote) {
      await deleteTraderNote(norm)
      return
    }

    const next: Record<string, TraderNoteEntry> = {
      ...notes.value,
      [norm]: {
        alias: cleanAlias,
        note: cleanNote,
        updatedAt: new Date().toISOString(),
      },
    }
    notes.value = next
    writeStored(next)

    const isZh = String(locale.value || '').toLowerCase().startsWith('zh')
    try {
      ElMessage.success(isZh ? '备注已保存' : 'Trader note saved')
    } catch {
      /* no DOM */
    }

    if (isAuthenticated.value && jwt.value) {
      try {
        await fetch(`${baseUrl.value}/api/leads/notes/${encodeURIComponent(norm)}`, {
          method: 'PUT',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${jwt.value}`,
          },
          body: JSON.stringify({
            alias: cleanAlias,
            note: cleanNote,
          }),
        })
      } catch {
        /* graceful offline/401 fallback */
      }
    }
  }

  async function deleteTraderNote(address: string): Promise<void> {
    const norm = address.trim().toLowerCase()
    if (!ADDR_RE.test(norm)) return

    const next = { ...notes.value }
    delete next[norm]
    notes.value = next
    writeStored(next)

    const isZh = String(locale.value || '').toLowerCase().startsWith('zh')
    try {
      ElMessage.info(isZh ? '已清除备注' : 'Trader note cleared')
    } catch {
      /* no DOM */
    }

    if (isAuthenticated.value) {
      try {
        await api.del(`/api/leads/notes/${encodeURIComponent(norm)}`)
      } catch {
        /* graceful offline/401 fallback */
      }
    }
  }

  return {
    notes,
    getTraderNote,
    getTraderAlias,
    saveTraderNote,
    deleteTraderNote,
    loadTraderNotes,
  }
}
