import { ref } from 'vue'

const open = ref(false)

/** Global ⌘K / "/" command palette state (module singleton). */
export function useCommandPalette() {
  return {
    open,
    show: () => { open.value = true },
    hide: () => { open.value = false },
    toggle: () => { open.value = !open.value },
  }
}
