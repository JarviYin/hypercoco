<template>
  <button
    type="button"
    class="theme-toggle"
    :aria-label="`${t('switchTheme')} · ${themeText}`"
    :title="`${t('switchTheme')} · ${themeText}`"
    @click="toggleTheme"
  >
    <svg v-if="theme === ThemeEnum.Dark" class="theme-toggle__svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.4" />
      <path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M12.6 3.4l-1 1M4.4 11.6l-1 1" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
    </svg>
    <svg v-else class="theme-toggle__svg" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M13.2 9.8A5.5 5.5 0 0 1 6.2 2.8a5.5 5.5 0 1 0 7 7Z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
</template>

<script lang="ts" setup>
import { useTheme } from "../hooks/useTheme";
import useI18n from "../hooks/useI18n";
const { theme, ThemeEnum, themeText, toggleTheme } = useTheme();
const { t } = useI18n();
</script>

<style lang="scss" scoped>
.theme-toggle {
  display: inline-flex;
  width: 30px;
  height: 30px;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: var(--hc-muted);
  background: transparent;
  border: 1px solid var(--hc-line);
  border-radius: var(--hc-radius);
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease, background-color 120ms ease;

  &:hover {
    color: var(--hc-ink);
    background: var(--hc-hover);
    border-color: var(--hc-line-strong);
  }

  &:focus-visible {
    outline: 2px solid var(--hc-accent);
    outline-offset: 2px;
  }
}

.theme-toggle__svg {
  width: 15px;
  height: 15px;
}
</style>
