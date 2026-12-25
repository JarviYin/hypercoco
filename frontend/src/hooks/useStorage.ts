import { ref, watch } from 'vue'
import { createGlobalState } from '@vueuse/core'

function parseStoredValue<T>(value: string): T {
  try {
    return JSON.parse(value) as T
  } catch {
    return value as T
  }
}

function readLocal<T>(key: string, fallback: T): T {
  try {
    const item = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    return item !== null ? parseStoredValue<T>(item) : fallback
  } catch {
    return fallback
  }
}

function writeLocal<T>(key: string, value: T): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
  } catch { /* ignore storage errors */ }
}

function useStorage<T>(key: string, defaultValue: T) {
  const storedValue = ref<T>(readLocal(key, defaultValue))
  watch(() => storedValue.value, (v) => writeLocal(key, v), { deep: true })
  return storedValue
}

export function usePersistentStorage<T>(key: string, defaultValue: T) {
  return createGlobalState(() => useStorage<T>(key, defaultValue))()
}

export default useStorage
