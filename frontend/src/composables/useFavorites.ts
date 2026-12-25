import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import useApi from '@/hooks/useApi'
import useAuth from '@/hooks/useAuth'
import useI18n from '@/hooks/useI18n'

const STORAGE_KEY = 'hc_favorite_traders_v1'

function readStored(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return Array.from(
      new Set(
        parsed
          .map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : ''))
          .filter((x) => /^0x[a-f0-9]{40}$/.test(x)),
      ),
    )
  } catch {
    return []
  }
}

function writeStored(list: string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* ignore storage quota errors */
  }
}

const favorites = ref<string[]>(typeof window !== 'undefined' ? readStored() : [])
let loadedOnce = false

export function useFavorites() {
  const { api } = useApi()
  const { isAuthenticated } = useAuth()
  const { locale } = useI18n()

  const favoriteSet = computed(() => new Set(favorites.value))
  const favoriteCount = computed(() => favorites.value.length)

  function isFavorite(address: string | null | undefined): boolean {
    if (!address) return false
    return favoriteSet.value.has(address.trim().toLowerCase())
  }

  async function loadFavorites(force = false): Promise<void> {
    if (loadedOnce && !force) return
    loadedOnce = true
    if (!isAuthenticated.value) return
    try {
      const res = await api.get<{ addresses?: string[] }>('/api/leads/favorites')
      if (Array.isArray(res?.addresses)) {
        const merged = Array.from(
          new Set([
            ...res.addresses.map((a) => a.trim().toLowerCase()),
            ...favorites.value,
          ]),
        ).filter((a) => /^0x[a-f0-9]{40}$/.test(a))
        favorites.value = merged
        writeStored(merged)
      }
    } catch {
      /* gracefully no-op on 401/404 or offline */
    }
  }

  async function toggleFavorite(address: string, displayName?: string): Promise<boolean> {
    const norm = address.trim().toLowerCase()
    if (!/^0x[a-f0-9]{40}$/.test(norm)) return false

    const wasFav = favoriteSet.value.has(norm)
    const next = wasFav
      ? favorites.value.filter((a) => a !== norm)
      : [norm, ...favorites.value]

    favorites.value = next
    writeStored(next)

    const isZh = String(locale.value || '').toLowerCase().startsWith('zh')
    const label = displayName ? ` ${displayName}` : ''
    try {
      if (wasFav) {
        ElMessage.info(isZh ? `已取消收藏${label}` : `Removed${label} from Favorites`)
      } else {
        ElMessage.success(isZh ? `已收藏${label}` : `Added${label} to Favorites`)
      }
    } catch {
      /* no DOM */
    }

    if (isAuthenticated.value) {
      try {
        if (wasFav) {
          await api.del(`/api/leads/favorites/${encodeURIComponent(norm)}`)
        } else {
          await api.post(`/api/leads/favorites/${encodeURIComponent(norm)}`, {})
        }
      } catch {
        /* gracefully no-op on 401/404 */
      }
    }

    return !wasFav
  }

  return {
    favorites,
    favoriteSet,
    favoriteCount,
    isFavorite,
    toggleFavorite,
    loadFavorites,
  }
}
